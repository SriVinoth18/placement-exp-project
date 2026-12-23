export const SYNC_REQUEST_TIMEOUT_MS = 10000;
export const MAX_TRANSIENT_SYNC_RETRIES = 3;
const RETRY_BASE_DELAYS_MS = [350, 750, 1500];
const DEFAULT_JITTER_MAX_MS = 120;

function isProductionEnv() {
  try {
    if (typeof process !== 'undefined' && process.env?.NODE_ENV === 'production') {
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

export function logAuthDiagnostic(event, details = {}, suppress = false) {
  if (suppress || isProductionEnv()) {
    return;
  }
  console.debug('[PlaceVault Auth]', JSON.stringify({ event, ...details }));
}

export function computeBackoffWithJitter(
  attempt,
  {
    baseDelays = RETRY_BASE_DELAYS_MS,
    jitterMaxMs = DEFAULT_JITTER_MAX_MS,
    randomFn = Math.random,
  } = {}
) {
  const base = baseDelays[Math.min(attempt, baseDelays.length - 1)] ?? 1500;
  const jitter = jitterMaxMs > 0 ? Math.floor(randomFn() * jitterMaxMs) : 0;
  return base + jitter;
}

export function cancellableWait(ms, signal) {
  if (signal?.aborted) {
    const err = new Error('Sync cancelled');
    err.name = 'AbortError';
    return Promise.reject(err);
  }

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      const err = new Error('Sync cancelled');
      err.name = 'AbortError';
      reject(err);
    };

    const timer = setTimeout(() => {
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      resolve();
    }, ms);

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

export function isAbortOrCancelError(err) {
  return (
    err?.name === 'AbortError' ||
    err?.name === 'CanceledError' ||
    err?.code === 'ERR_CANCELED'
  );
}

/**
 * Classifies frontend auth/sync errors cleanly without exposing tokens or raw payloads.
 */
export function classifyAuthSyncError(err) {
  if (isAbortOrCancelError(err)) {
    return {
      category: 'ABORTED',
      retryable: false,
      allowTokenRefresh: false,
      userMessage: null,
    };
  }

  const httpStatus = err?.response?.status;
  const serverCode = String(err?.response?.data?.code || '').toUpperCase();
  const fbCode = String(err?.code || '');

  // Temporary Firebase cert-fetch / Auth service / DB outages returned as 503
  if (
    httpStatus === 503 ||
    httpStatus === 502 ||
    httpStatus === 504 ||
    serverCode === 'AUTH_SERVICE_UNAVAILABLE' ||
    serverCode === 'DATABASE_UNAVAILABLE' ||
    serverCode === 'AUTH_CONFIGURATION_ERROR'
  ) {
    return {
      category: 'SERVICE_UNAVAILABLE',
      retryable: true,
      allowTokenRefresh: false,
      userMessage: 'Server or authentication service is temporarily unavailable. Please retry.',
    };
  }

  // Genuine 401 token / session errors (allow 1 forced token refresh, never infinite)
  if (httpStatus === 401) {
    return {
      category: 'AUTH_REJECTED',
      retryable: false,
      allowTokenRefresh: true,
      userMessage: 'Your session expired or could not be verified. Please sign in again.',
    };
  }

  if (httpStatus === 429) {
    return {
      category: 'RATE_LIMITED',
      retryable: false,
      allowTokenRefresh: false,
      userMessage: 'Too many sign-in attempts. Please wait a moment and try again.',
    };
  }

  // Network errors, proxy failures, timeouts, or 500 server errors
  if (
    !err?.response ||
    httpStatus >= 500 ||
    fbCode === 'auth/network-request-failed' ||
    err?.code === 'ECONNABORTED' ||
    err?.code === 'ERR_NETWORK'
  ) {
    return {
      category: 'SERVICE_UNAVAILABLE',
      retryable: true,
      allowTokenRefresh: false,
      userMessage: 'Failed to sync user profile with server. Please check your connection and retry.',
    };
  }

  return {
    category: 'SYNC_FAILED',
    retryable: false,
    allowTokenRefresh: false,
    userMessage: 'Failed to sync user profile with server',
  };
}

/**
 * Pure, testable coordinator managing single-flight sync, bounded retries,
 * single forced token refresh on 401, and epoch/AbortController cancellation.
 */
export function createAuthSyncCoordinator({
  postSync,
  onStateChange = () => {},
  maxRetries = MAX_TRANSIENT_SYNC_RETRIES,
  timeoutMs = SYNC_REQUEST_TIMEOUT_MS,
  waitFn = cancellableWait,
  backoffFn = computeBackoffWithJitter,
  suppressDiagnostics = false,
} = {}) {
  let sessionEpoch = 0;
  let activeUid = null;
  let syncedUid = null;
  let currentUser = null;
  let inFlightEntry = null;
  let activeAbortController = null;

  function abortInFlight(reason = 'session_reset') {
    sessionEpoch += 1;
    if (activeAbortController) {
      activeAbortController.abort();
      activeAbortController = null;
    }
    inFlightEntry = null;
    logAuthDiagnostic('sync_aborted', { reason, epoch: sessionEpoch }, suppressDiagnostics);
  }

  function resetSession() {
    abortInFlight('sign_out_or_reset');
    activeUid = null;
    syncedUid = null;
    currentUser = null;
    onStateChange({
      user: null,
      syncing: false,
      error: null,
      errorCategory: null,
    });
  }

  async function syncUser(fbUser) {
    if (!fbUser) {
      resetSession();
      return null;
    }

    const uid = fbUser.uid;
    if (activeUid && activeUid !== uid) {
      abortInFlight('account_switched');
      syncedUid = null;
      currentUser = null;
      onStateChange({
        user: null,
        syncing: false,
        error: null,
        errorCategory: null,
      });
    }
    activeUid = uid;

    // Deduplicate concurrent sync requests for the same active user
    if (inFlightEntry && inFlightEntry.uid === uid && inFlightEntry.epoch === sessionEpoch) {
      logAuthDiagnostic('sync_deduplicated', { epoch: sessionEpoch }, suppressDiagnostics);
      return inFlightEntry.promise;
    }

    const callEpoch = sessionEpoch;
    const controller = new AbortController();
    activeAbortController = controller;

    onStateChange({
      syncing: true,
      error: null,
      errorCategory: null,
    });

    const syncStartedAt = Date.now();

    const runSync = async () => {
      let didForceRefresh = false;
      let transientAttempts = 0;

      while (true) {
        if (sessionEpoch !== callEpoch || controller.signal.aborted) {
          const abortErr = new Error('Stale sync cancelled');
          abortErr.name = 'AbortError';
          throw abortErr;
        }

        const attemptNumber = transientAttempts + (didForceRefresh ? 1 : 0);
        logAuthDiagnostic(
          'sync_attempt_start',
          { epoch: callEpoch, attempt: attemptNumber, forceRefresh: didForceRefresh },
          suppressDiagnostics
        );

        try {
          const token = await fbUser.getIdToken(didForceRefresh);
          if (!token) {
            throw new Error('Unable to obtain Firebase ID token');
          }

          if (sessionEpoch !== callEpoch || controller.signal.aborted) {
            const abortErr = new Error('Stale sync cancelled');
            abortErr.name = 'AbortError';
            throw abortErr;
          }

          const { data } = await postSync(token, {
            signal: controller.signal,
            timeout: timeoutMs,
          });

          if (sessionEpoch !== callEpoch || controller.signal.aborted) {
            logAuthDiagnostic('stale_sync_ignored', { epoch: callEpoch }, suppressDiagnostics);
            return null;
          }

          syncedUid = uid;
          currentUser = data;
          onStateChange({
            user: data,
            syncing: false,
            error: null,
            errorCategory: null,
          });

          logAuthDiagnostic(
            'sync_completed',
            {
              epoch: callEpoch,
              attempts: attemptNumber + 1,
              durationMs: Date.now() - syncStartedAt,
              httpStatus: 200,
            },
            suppressDiagnostics
          );

          return data;
        } catch (err) {
          if (sessionEpoch !== callEpoch || controller.signal.aborted || isAbortOrCancelError(err)) {
            logAuthDiagnostic(
              'sync_cancelled',
              { epoch: callEpoch, durationMs: Date.now() - syncStartedAt },
              suppressDiagnostics
            );
            return null;
          }

          const classified = classifyAuthSyncError(err);

          if (classified.allowTokenRefresh && !didForceRefresh) {
            didForceRefresh = true;
            logAuthDiagnostic(
              'token_refresh_retry',
              { epoch: callEpoch, httpStatus: err?.response?.status || 401 },
              suppressDiagnostics
            );
            continue;
          }

          if (classified.retryable && transientAttempts < maxRetries) {
            const delayMs = backoffFn(transientAttempts);
            transientAttempts += 1;
            logAuthDiagnostic(
              'transient_sync_retry',
              {
                epoch: callEpoch,
                retryAttempt: transientAttempts,
                delayMs,
                httpStatus: err?.response?.status || null,
                errorCategory: classified.category,
              },
              suppressDiagnostics
            );
            try {
              await waitFn(delayMs, controller.signal);
            } catch (waitErr) {
              if (sessionEpoch !== callEpoch || controller.signal.aborted || isAbortOrCancelError(waitErr)) {
                logAuthDiagnostic(
                  'sync_cancelled',
                  { epoch: callEpoch, durationMs: Date.now() - syncStartedAt },
                  suppressDiagnostics
                );
                return null;
              }
              throw waitErr;
            }
            continue;
          }

          if (sessionEpoch !== callEpoch) {
            return null;
          }

          syncedUid = null;
          currentUser = null;
          onStateChange({
            user: null,
            syncing: false,
            error: classified.userMessage,
            errorCategory: classified.category,
          });

          logAuthDiagnostic(
            'sync_failed',
            {
              epoch: callEpoch,
              httpStatus: err?.response?.status || null,
              errorCategory: classified.category,
              durationMs: Date.now() - syncStartedAt,
            },
            suppressDiagnostics
          );

          throw err;
        }
      }
    };

    const entry = {
      uid,
      epoch: callEpoch,
      promise: null,
    };

    entry.promise = runSync().finally(() => {
      if (inFlightEntry === entry) {
        inFlightEntry = null;
      }
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
      if (sessionEpoch === callEpoch) {
        onStateChange({ syncing: false });
      }
    });

    inFlightEntry = entry;
    return entry.promise;
  }

  return {
    syncUser,
    resetSession,
    abortInFlight,
    isSyncedFor(uid) {
      return Boolean(uid && syncedUid === uid && currentUser);
    },
    getState() {
      return {
        sessionEpoch,
        activeUid,
        syncedUid,
        currentUser,
      };
    },
  };
}
