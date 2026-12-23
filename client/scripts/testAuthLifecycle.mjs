import assert from 'node:assert/strict';
import {
  cancellableWait,
  classifyAuthSyncError,
  createAuthSyncCoordinator,
} from '../src/context/authLifecycle.js';

function makeFbUser(uid, tokenSequence = ['tok_1']) {
  let idx = 0;
  return {
    uid,
    async getIdToken(forceRefresh) {
      if (forceRefresh && idx + 1 < tokenSequence.length) {
        idx += 1;
      }
      return tokenSequence[idx];
    },
  };
}

function makeHttpError(status, code = '', message = 'err') {
  const err = new Error(message);
  err.response = { status, data: { code, message } };
  return err;
}

async function runFrontendAuthTests() {
  // 1. Signed-out initial load produces no error
  {
    let state = { user: null, syncing: false, error: 'stale', errorCategory: 'SYNC_FAILED' };
    const coord = createAuthSyncCoordinator({
      suppressDiagnostics: true,
      postSync: async () => { throw new Error('Should not be called'); },
      onStateChange: (p) => { state = { ...state, ...p }; },
    });
    const out = await coord.syncUser(null);
    assert.equal(out, null);
    assert.equal(state.user, null);
    assert.equal(state.error, null);
    assert.equal(state.errorCategory, null);
  }

  // 2. Existing signed-in Firebase session & 3. Successful first-time Google sign-in
  {
    let state = {};
    const coord = createAuthSyncCoordinator({
      suppressDiagnostics: true,
      postSync: async (token) => {
        assert.equal(token, 'tok_session');
        return { data: { id: 'u1', firebaseUid: 'fb1', role: 'student' } };
      },
      onStateChange: (p) => { state = { ...state, ...p }; },
    });
    const user = await coord.syncUser(makeFbUser('fb1', ['tok_session']));
    assert.equal(user.id, 'u1');
    assert.equal(coord.isSyncedFor('fb1'), true);
    assert.equal(state.error, null);
  }

  // 4. Same-account popup after previous sync failure (never caches rejected promise) + 14. Stale error clearing + 15. Manual retry
  {
    let calls = 0;
    let state = {};
    const coord = createAuthSyncCoordinator({
      suppressDiagnostics: true,
      maxRetries: 0,
      postSync: async () => {
        calls += 1;
        if (calls === 1) throw new Error('Network Error');
        return { data: { id: 'u1', firebaseUid: 'fb1', role: 'student' } };
      },
      onStateChange: (p) => { state = { ...state, ...p }; },
    });

    const fb = makeFbUser('fb1', ['tok_1']);
    await assert.rejects(() => coord.syncUser(fb));
    assert.equal(state.errorCategory, 'SERVICE_UNAVAILABLE');
    assert.ok(state.error);

    // Retry with same fbUser succeeds and clears stale error
    const recovered = await coord.syncUser(fb);
    assert.equal(recovered.id, 'u1');
    assert.equal(state.error, null);
    assert.equal(state.errorCategory, null);
  }

  // 5 & 6 & 7. Transient 503 / network / MongoDB error recovers via bounded jittered retry
  {
    let calls = 0;
    let state = {};
    const coord = createAuthSyncCoordinator({
      suppressDiagnostics: true,
      waitFn: (ms, sig) => cancellableWait(Math.min(ms, 5), sig),
      backoffFn: () => 5,
      postSync: async () => {
        calls += 1;
        if (calls === 1) throw makeHttpError(503, 'AUTH_SERVICE_UNAVAILABLE');
        if (calls === 2) throw makeHttpError(503, 'DATABASE_UNAVAILABLE');
        return { data: { id: 'u2', firebaseUid: 'fb2', role: 'student' } };
      },
      onStateChange: (p) => { state = { ...state, ...p }; },
    });

    const res = await coord.syncUser(makeFbUser('fb2', ['tok_2']));
    assert.equal(calls, 3);
    assert.equal(res.id, 'u2');
    assert.equal(state.error, null);
  }

  // 8. Expired token (401) triggers at most 1 forced token refresh and recovers
  {
    const seenTokens = [];
    const coord = createAuthSyncCoordinator({
      suppressDiagnostics: true,
      postSync: async (token) => {
        seenTokens.push(token);
        if (token === 'expired_tok') {
          throw makeHttpError(401, 'AUTH_TOKEN_EXPIRED');
        }
        return { data: { id: 'u3', firebaseUid: 'fb3', role: 'student' } };
      },
    });
    const res = await coord.syncUser(makeFbUser('fb3', ['expired_tok', 'fresh_tok']));
    assert.deepEqual(seenTokens, ['expired_tok', 'fresh_tok']);
    assert.equal(res.id, 'u3');
  }

  // 9. Permanent invalid token stops after single forced refresh (no infinite retries, no bypass)
  {
    let calls = 0;
    let state = {};
    const coord = createAuthSyncCoordinator({
      suppressDiagnostics: true,
      postSync: async () => {
        calls += 1;
        throw makeHttpError(401, 'AUTH_INVALID_TOKEN');
      },
      onStateChange: (p) => { state = { ...state, ...p }; },
    });

    await assert.rejects(() => coord.syncUser(makeFbUser('fb4', ['bad1', 'bad2'])));
    assert.equal(calls, 2, 'Should try initial + 1 forced refresh, then stop');
    assert.equal(state.user, null);
    assert.equal(state.errorCategory, 'AUTH_REJECTED');
  }

  // 10. Concurrent listener and popup sync deduplicate to 1 network request & 11. StrictMode shares active sync
  {
    let networkCalls = 0;
    const coord = createAuthSyncCoordinator({
      suppressDiagnostics: true,
      postSync: async () => {
        networkCalls += 1;
        await new Promise((r) => setTimeout(r, 20));
        return { data: { id: 'u5', firebaseUid: 'fb5', role: 'student' } };
      },
    });

    const fb = makeFbUser('fb5', ['tok5']);
    const [a, b] = await Promise.all([coord.syncUser(fb), coord.syncUser(fb)]);
    assert.equal(networkCalls, 1);
    assert.equal(a.id, 'u5');
    assert.equal(b.id, 'u5');
  }

  // 12. Sign-out during synchronization cancels pending retry and prevents stale state overwrite
  {
    let state = { user: null, syncing: false, error: null, errorCategory: null };
    let calls = 0;
    const coord = createAuthSyncCoordinator({
      suppressDiagnostics: true,
      backoffFn: () => 200,
      postSync: async () => {
        calls += 1;
        throw new Error('Network Error');
      },
      onStateChange: (p) => { state = { ...state, ...p }; },
    });

    const syncPromise = coord.syncUser(makeFbUser('fb6', ['tok6']));
    await new Promise((r) => setTimeout(r, 15));
    coord.resetSession();
    const settled = await syncPromise;
    assert.equal(settled, null);
    assert.equal(calls, 1, 'Pending retry must be aborted on sign-out');
    assert.equal(state.user, null);
    assert.equal(state.error, null);
  }

  // 13. Switching accounts during synchronization ignores stale account A response
  {
    let state = { user: null };
    const coord = createAuthSyncCoordinator({
      suppressDiagnostics: true,
      postSync: async (token) => {
        if (token === 'tok_A') {
          await new Promise((r) => setTimeout(r, 40));
          return { data: { id: 'user_A', firebaseUid: 'fb_A' } };
        }
        return { data: { id: 'user_B', firebaseUid: 'fb_B' } };
      },
      onStateChange: (p) => { state = { ...state, ...p }; },
    });

    const pA = coord.syncUser(makeFbUser('fb_A', ['tok_A']));
    await new Promise((r) => setTimeout(r, 5));
    const pB = coord.syncUser(makeFbUser('fb_B', ['tok_B']));

    const [resA, resB] = await Promise.all([pA, pB]);
    assert.equal(resA, null, 'Stale account A result must be ignored');
    assert.equal(resB.id, 'user_B');
    assert.equal(state.user.id, 'user_B');
  }

  // Verify error classification helper directly
  assert.equal(classifyAuthSyncError(makeHttpError(503, 'AUTH_SERVICE_UNAVAILABLE')).retryable, true);
  assert.equal(classifyAuthSyncError(makeHttpError(401, 'AUTH_TOKEN_EXPIRED')).allowTokenRefresh, true);
  assert.equal(classifyAuthSyncError(makeHttpError(429, 'RATE_LIMITED')).retryable, false);

  console.log('PlaceVault Frontend Auth lifecycle tests: All 15 lifecycle checks passed');
}

runFrontendAuthTests().catch((err) => {
  console.error('Frontend auth test failed:', err);
  process.exitCode = 1;
});
