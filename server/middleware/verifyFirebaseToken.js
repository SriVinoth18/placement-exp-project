import crypto from 'node:crypto';
import { getFirebaseAdmin } from '../config/firebaseAdmin.js';
import User from '../models/User.js';

const TRANSIENT_CERT_RETRY_DELAY_MS = 250;

function logAuthServer(event, fields = {}) {
  if (
    process.env.NODE_ENV === 'production' ||
    process.env.SUPPRESS_DEV_DIAGNOSTICS === 'true'
  ) {
    return;
  }
  console.debug('[PlaceVault Auth Server]', JSON.stringify({ event, ...fields }));
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function classifyFirebaseVerifyError(error) {
  const code = String(error?.code || '');
  const msg = String(error?.message || '').toLowerCase();

  if (
    code === 'app/invalid-credential' ||
    code === 'app/no-app' ||
    msg.includes('firebase admin credentials missing') ||
    msg.includes('must initialize app with a cert credential')
  ) {
    return {
      httpStatus: 503,
      errorCode: 'AUTH_CONFIGURATION_ERROR',
      message: 'Authentication service is not configured on the server.',
      retryable: false,
    };
  }

  const isTransientCertOrNetwork =
    code === 'app/network-error' ||
    code === 'app/network-timeout' ||
    code === 'auth/internal-error' ||
    msg.includes('error fetching public keys') ||
    msg.includes('error fetching json web keys') ||
    msg.includes('error while making request') ||
    msg.includes('enotfound') ||
    msg.includes('etimedout') ||
    msg.includes('econnreset') ||
    msg.includes('eai_again') ||
    msg.includes('econnrefused') ||
    msg.includes('ehostunreach') ||
    msg.includes('socket hang up');

  if (isTransientCertOrNetwork) {
    return {
      httpStatus: 503,
      errorCode: 'AUTH_SERVICE_UNAVAILABLE',
      message: 'Authentication verification service is temporarily unavailable. Please try again.',
      retryable: true,
    };
  }

  if (code === 'auth/id-token-expired') {
    return {
      httpStatus: 401,
      errorCode: 'AUTH_TOKEN_EXPIRED',
      message: 'Authentication token has expired.',
      retryable: false,
    };
  }

  if (
    code === 'auth/id-token-revoked' ||
    code === 'auth/user-disabled' ||
    code === 'auth/user-not-found'
  ) {
    return {
      httpStatus: 401,
      errorCode: 'AUTH_TOKEN_REVOKED',
      message: 'Authentication session is no longer valid. Please sign in again.',
      retryable: false,
    };
  }

  return {
    httpStatus: 401,
    errorCode: 'AUTH_INVALID_TOKEN',
    message: 'Invalid or expired token',
    retryable: false,
  };
}

export function isTransientDatabaseError(error) {
  const name = String(error?.name || '');
  const code = String(error?.code || '').toUpperCase();
  const msg = String(error?.message || '').toLowerCase();

  return (
    name === 'MongoNetworkError' ||
    name === 'MongoServerSelectionError' ||
    name === 'MongooseServerSelectionError' ||
    name === 'MongoNetworkTimeoutError' ||
    code === 'ETIMEDOUT' ||
    code === 'ECONNRESET' ||
    code === 'ECONNREFUSED' ||
    msg.includes('topology was destroyed') ||
    msg.includes('server selection timed out') ||
    msg.includes('buffering timed out')
  );
}

export function createVerifyFirebaseToken({
  getAdminFn = getFirebaseAdmin,
  UserModel = User,
  retryDelayMs = TRANSIENT_CERT_RETRY_DELAY_MS,
} = {}) {
  return async function verifyFirebaseToken(req, res, next) {
    const requestId = crypto.randomUUID().slice(0, 8);
    const requestStart = Date.now();
    req.authRequestId = requestId;

    logAuthServer('request_arrival', { requestId, path: req.originalUrl || req.url });

    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      logAuthServer('missing_bearer', {
        requestId,
        status: 401,
        durationMs: Date.now() - requestStart,
      });
      return res.status(401).json({
        code: 'AUTH_MISSING_TOKEN',
        message: 'Authentication required',
      });
    }

    const token = authHeader.split('Bearer ')[1]?.trim();
    if (!token) {
      return res.status(401).json({
        code: 'AUTH_MISSING_TOKEN',
        message: 'Authentication required',
      });
    }

    let decoded;
    const verifyStart = Date.now();

    for (let attempt = 0; attempt <= 1; attempt++) {
      try {
        const admin = getAdminFn();
        decoded = await admin.auth().verifyIdToken(token);
        break;
      } catch (error) {
        const classified = classifyFirebaseVerifyError(error);
        if (classified.retryable && attempt === 0) {
          logAuthServer('verify_retry_transient', {
            requestId,
            errorCode: error?.code || classified.errorCode,
            verifyDurationMs: Date.now() - verifyStart,
          });
          await wait(retryDelayMs);
          continue;
        }

        logAuthServer('verify_failed', {
          requestId,
          sanitizedErrorCode: error?.code || classified.errorCode,
          classifiedCode: classified.errorCode,
          httpStatus: classified.httpStatus,
          verifyDurationMs: Date.now() - verifyStart,
        });
        console.error('Token verification failed:', classified.errorCode);
        return res.status(classified.httpStatus).json({
          code: classified.errorCode,
          message: classified.message,
        });
      }
    }

    const verifyDurationMs = Date.now() - verifyStart;
    const dbStart = Date.now();

    try {
      const defaultName = decoded.name || decoded.email?.split('@')[0] || 'User';
      let user;

      try {
        user = await UserModel.findOneAndUpdate(
          { firebaseUid: decoded.uid },
          {
            $setOnInsert: {
              firebaseUid: decoded.uid,
              email: decoded.email || '',
              name: defaultName,
              avatar: decoded.picture || '',
            },
          },
          { upsert: true, new: true }
        );
      } catch (dbError) {
        if (dbError?.code === 11000) {
          user = await UserModel.findOne({ firebaseUid: decoded.uid });
        } else {
          throw dbError;
        }
      }

      const dbDurationMs = Date.now() - dbStart;

      if (!user) {
        logAuthServer('user_missing_after_upsert', {
          requestId,
          verifyDurationMs,
          dbDurationMs,
          httpStatus: 500,
        });
        return res.status(500).json({
          code: 'DATABASE_ERROR',
          message: 'Failed to load user record',
        });
      }

      logAuthServer('verify_succeeded', {
        requestId,
        verifyDurationMs,
        dbDurationMs,
        totalDurationMs: Date.now() - requestStart,
      });

      req.firebaseUser = decoded;
      req.user = user;
      next();
    } catch (error) {
      const dbDurationMs = Date.now() - dbStart;
      const transientDb = isTransientDatabaseError(error);
      const httpStatus = transientDb ? 503 : 500;
      const errorCode = transientDb ? 'DATABASE_UNAVAILABLE' : 'DATABASE_ERROR';

      logAuthServer('db_lookup_failed', {
        requestId,
        verifyDurationMs,
        dbDurationMs,
        errorCode,
        httpStatus,
      });
      console.error('User lookup failed:', error?.name || errorCode);

      return res.status(httpStatus).json({
        code: errorCode,
        message: transientDb
          ? 'Profile database is temporarily unavailable. Please try again.'
          : 'Database error while verifying user',
      });
    }
  };
}

export const verifyFirebaseToken = createVerifyFirebaseToken();
