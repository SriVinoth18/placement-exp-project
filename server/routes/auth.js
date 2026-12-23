import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import User from '../models/User.js';
import {
  isTransientDatabaseError,
  verifyFirebaseToken,
} from '../middleware/verifyFirebaseToken.js';

function logAuthRoute(event, fields = {}) {
  if (
    process.env.NODE_ENV === 'production' ||
    process.env.SUPPRESS_DEV_DIAGNOSTICS === 'true'
  ) {
    return;
  }
  console.debug('[PlaceVault Auth Server]', JSON.stringify({ event, ...fields }));
}

export function createAuthRouter({
  authMiddleware = verifyFirebaseToken,
  UserModel = User,
  limiter = null,
} = {}) {
  const router = Router();

  const authLimiter =
    limiter ||
    rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 30,
      message: {
        code: 'RATE_LIMITED',
        message: 'Too many auth requests, please try again later',
      },
    });

  router.post('/sync', authLimiter, authMiddleware, async (req, res) => {
    const start = Date.now();
    const requestId = req.authRequestId || 'sync';

    try {
      const { firebaseUser } = req;
      const updates = {
        email: firebaseUser.email || req.user.email,
        name: firebaseUser.name || req.user.name,
        avatar: firebaseUser.picture || req.user.avatar,
      };

      const dbStart = Date.now();
      const user = await UserModel.findOneAndUpdate(
        { firebaseUid: firebaseUser.uid },
        { $set: updates },
        { new: true }
      );
      const dbDurationMs = Date.now() - dbStart;

      if (!user) {
        logAuthRoute('sync_user_not_found', {
          requestId,
          dbDurationMs,
          httpStatus: 500,
          totalDurationMs: Date.now() - start,
        });
        return res.status(500).json({
          code: 'DATABASE_ERROR',
          message: 'Failed to sync user profile',
        });
      }

      logAuthRoute('sync_completed', {
        requestId,
        dbDurationMs,
        httpStatus: 200,
        totalDurationMs: Date.now() - start,
      });

      return res.json({
        id: user._id,
        firebaseUid: user.firebaseUid,
        email: user.email,
        name: user.name,
        avatar: user.avatar,
        role: user.role,
      });
    } catch (error) {
      const transientDb = isTransientDatabaseError(error);
      const httpStatus = transientDb ? 503 : 500;
      const code = transientDb ? 'DATABASE_UNAVAILABLE' : 'SYNC_FAILED';

      logAuthRoute('sync_failed', {
        requestId,
        errorCode: code,
        httpStatus,
        totalDurationMs: Date.now() - start,
      });
      console.error('Auth sync error:', error?.name || code);

      return res.status(httpStatus).json({
        code,
        message: transientDb
          ? 'Profile database is temporarily unavailable. Please try again.'
          : 'Failed to sync user profile',
      });
    }
  });

  router.get('/me', authMiddleware, async (req, res) => {
    return res.json({
      id: req.user._id,
      firebaseUid: req.user.firebaseUid,
      email: req.user.email,
      name: req.user.name,
      avatar: req.user.avatar,
      role: req.user.role,
    });
  });

  return router;
}

export default createAuthRouter();
