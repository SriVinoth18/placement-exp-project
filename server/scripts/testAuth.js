import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import {
  classifyFirebaseVerifyError,
  createVerifyFirebaseToken,
} from '../middleware/verifyFirebaseToken.js';
import { createAuthRouter } from '../routes/auth.js';

function startServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

async function runBackendAuthTests() {
  // 1. Verify error classification distinguishes transient cert/network failures from invalid tokens
  {
    const certNetErr = new Error('Error fetching public keys for Google certs: getaddrinfo ENOTFOUND www.googleapis.com');
    certNetErr.code = 'auth/argument-error';
    const c1 = classifyFirebaseVerifyError(certNetErr);
    assert.equal(c1.httpStatus, 503);
    assert.equal(c1.errorCode, 'AUTH_SERVICE_UNAVAILABLE');
    assert.equal(c1.retryable, true);

    const expiredErr = new Error('Firebase ID token has expired.');
    expiredErr.code = 'auth/id-token-expired';
    const c2 = classifyFirebaseVerifyError(expiredErr);
    assert.equal(c2.httpStatus, 401);
    assert.equal(c2.errorCode, 'AUTH_TOKEN_EXPIRED');
    assert.equal(c2.retryable, false);

    const invalidSigErr = new Error('Firebase ID token has invalid signature.');
    invalidSigErr.code = 'auth/argument-error';
    const c3 = classifyFirebaseVerifyError(invalidSigErr);
    assert.equal(c3.httpStatus, 401);
    assert.equal(c3.errorCode, 'AUTH_INVALID_TOKEN');
    assert.equal(c3.retryable, false);
  }

  // 2. Initial transient Firebase cert-fetch failure recovers on single backend retry
  {
    let verifyAttempts = 0;
    const fakeUser = {
      _id: 'mongo_u1',
      firebaseUid: 'fb_u1',
      email: 'student@example.edu',
      name: 'Student One',
      avatar: '',
      role: 'student',
    };

    const middleware = createVerifyFirebaseToken({
      retryDelayMs: 5,
      getAdminFn: () => ({
        auth: () => ({
          verifyIdToken: async () => {
            verifyAttempts += 1;
            if (verifyAttempts === 1) {
              const err = new Error('Error fetching public keys for Google certs: ECONNRESET');
              err.code = 'auth/argument-error';
              throw err;
            }
            return {
              uid: 'fb_u1',
              email: 'student@example.edu',
              name: 'Student One',
              picture: '',
            };
          },
        }),
      }),
      UserModel: {
        findOneAndUpdate: async () => fakeUser,
      },
    });

    const app = express();
    app.use('/api/auth', createAuthRouter({
      authMiddleware: middleware,
      UserModel: { findOneAndUpdate: async () => fakeUser },
    }));

    const { server, baseUrl } = await startServer(app);
    try {
      const res = await fetch(`${baseUrl}/api/auth/sync`, {
        method: 'POST',
        headers: { Authorization: 'Bearer valid_token_1' },
      });
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.equal(verifyAttempts, 2, 'Should retry transient cert fetch once and succeed');
      assert.equal(body.firebaseUid, 'fb_u1');
    } finally {
      await new Promise((r) => server.close(r));
    }
  }

  // 3. Persistent Firebase cert-fetch/network outage returns 503 AUTH_SERVICE_UNAVAILABLE (never 401, never bypasses)
  {
    const middleware = createVerifyFirebaseToken({
      retryDelayMs: 5,
      getAdminFn: () => ({
        auth: () => ({
          verifyIdToken: async () => {
            const err = new Error('Error while making request: getaddrinfo ENOTFOUND www.googleapis.com');
            err.code = 'app/network-error';
            throw err;
          },
        }),
      }),
      UserModel: { findOneAndUpdate: async () => { throw new Error('Should not hit DB'); } },
    });

    const app = express();
    app.use('/api/auth', createAuthRouter({
      authMiddleware: middleware,
      UserModel: { findOneAndUpdate: async () => null },
    }));

    const { server, baseUrl } = await startServer(app);
    try {
      const res = await fetch(`${baseUrl}/api/auth/sync`, {
        method: 'POST',
        headers: { Authorization: 'Bearer any_token' },
      });
      const body = await res.json();
      assert.equal(res.status, 503);
      assert.equal(body.code, 'AUTH_SERVICE_UNAVAILABLE');
    } finally {
      await new Promise((r) => server.close(r));
    }
  }

  // 4. Permanent invalid / missing token returns 401 without bypassing auth
  {
    const middleware = createVerifyFirebaseToken({
      retryDelayMs: 5,
      getAdminFn: () => ({
        auth: () => ({
          verifyIdToken: async () => {
            const err = new Error('Firebase ID token has invalid signature.');
            err.code = 'auth/argument-error';
            throw err;
          },
        }),
      }),
      UserModel: { findOneAndUpdate: async () => null },
    });

    const app = express();
    app.use('/api/auth', createAuthRouter({
      authMiddleware: middleware,
      UserModel: { findOneAndUpdate: async () => null },
    }));

    const { server, baseUrl } = await startServer(app);
    try {
      const missingRes = await fetch(`${baseUrl}/api/auth/sync`, { method: 'POST' });
      assert.equal(missingRes.status, 401);

      const invalidRes = await fetch(`${baseUrl}/api/auth/sync`, {
        method: 'POST',
        headers: { Authorization: 'Bearer bad_token' },
      });
      const invalidBody = await invalidRes.json();
      assert.equal(invalidRes.status, 401);
      assert.equal(invalidBody.code, 'AUTH_INVALID_TOKEN');
    } finally {
      await new Promise((r) => server.close(r));
    }
  }

  // 5. MongoDB transient failure returns 503 DATABASE_UNAVAILABLE
  {
    const middleware = createVerifyFirebaseToken({
      retryDelayMs: 5,
      getAdminFn: () => ({
        auth: () => ({
          verifyIdToken: async () => ({ uid: 'fb_db_err', email: 'a@b.com', name: 'A' }),
        }),
      }),
      UserModel: {
        findOneAndUpdate: async () => {
          const err = new Error('Server selection timed out');
          err.name = 'MongoServerSelectionError';
          throw err;
        },
      },
    });

    const app = express();
    app.use('/api/auth', createAuthRouter({
      authMiddleware: middleware,
      UserModel: { findOneAndUpdate: async () => null },
    }));

    const { server, baseUrl } = await startServer(app);
    try {
      const res = await fetch(`${baseUrl}/api/auth/sync`, {
        method: 'POST',
        headers: { Authorization: 'Bearer ok_token' },
      });
      const body = await res.json();
      assert.equal(res.status, 503);
      assert.equal(body.code, 'DATABASE_UNAVAILABLE');
    } finally {
      await new Promise((r) => server.close(r));
    }
  }

  // 6. Concurrent first-time user creation handles E11000 duplicate-key race gracefully
  {
    const createdUser = {
      _id: 'mongo_concurrent',
      firebaseUid: 'fb_race',
      email: 'race@example.edu',
      name: 'Race User',
      avatar: '',
      role: 'student',
    };
    let upsertCalls = 0;

    const middleware = createVerifyFirebaseToken({
      getAdminFn: () => ({
        auth: () => ({
          verifyIdToken: async () => ({ uid: 'fb_race', email: 'race@example.edu', name: 'Race User' }),
        }),
      }),
      UserModel: {
        findOneAndUpdate: async () => {
          upsertCalls += 1;
          if (upsertCalls === 2) {
            const dup = new Error('E11000 duplicate key error');
            dup.code = 11000;
            throw dup;
          }
          return createdUser;
        },
        findOne: async () => createdUser,
      },
    });

    const app = express();
    app.use('/api/auth', createAuthRouter({
      authMiddleware: middleware,
      UserModel: { findOneAndUpdate: async () => createdUser },
    }));

    const { server, baseUrl } = await startServer(app);
    try {
      const [r1, r2] = await Promise.all([
        fetch(`${baseUrl}/api/auth/sync`, {
          method: 'POST',
          headers: { Authorization: 'Bearer tok_race' },
        }),
        fetch(`${baseUrl}/api/auth/sync`, {
          method: 'POST',
          headers: { Authorization: 'Bearer tok_race' },
        }),
      ]);
      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
    } finally {
      await new Promise((r) => server.close(r));
    }
  }

  console.log('PlaceVault Backend Auth tests: All 6 suites passed');
}

runBackendAuthTests().catch((err) => {
  console.error('Backend auth test failed:', err);
  process.exitCode = 1;
});
