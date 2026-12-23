/**
 * Pure request, timeout, retry, and Ask AI message-state helpers for PlaceVault AI.
 * Kept free of browser/Vite-only globals so deterministic Node tests can import directly.
 */

export const AI_REQUEST_TIMEOUTS = Object.freeze({
  analysis: 40000, // Deterministic GET (handles cold Cloudinary PDF retrieval + parsing)
  insights: 35000, // Lazy Gemini insights POST
  ask: 75000,      // Agentic Ask AI POST (coordinated above 65s backend overall cap)
  plan: 75000,     // Agentic Study Plan POST
});

let messageSequence = 0;

export function createChatMessageId(prefix = 'msg') {
  messageSequence += 1;
  return `${prefix}-${Date.now()}-${messageSequence}-${Math.random().toString(36).slice(2, 7)}`;
}

export function isRequestAborted(err, signal) {
  if (signal?.aborted) {
    return true;
  }
  const code = String(err?.code || '').toUpperCase();
  const name = String(err?.name || '');
  return (
    name === 'CanceledError' ||
    name === 'AbortError' ||
    code === 'ERR_CANCELED' ||
    Boolean(err?.__CANCEL__)
  );
}

/**
 * Only genuinely transient failures on idempotent GET analysis requests
 * are eligible for an automatic single retry.
 * Never retries 400, 401, 403, 404, 429, or aborted/canceled requests.
 */
export function isTransientAnalysisGetError(err, signal) {
  if (isRequestAborted(err, signal)) {
    return false;
  }

  const status = err?.response?.status;
  if (status !== undefined) {
    return status === 502 || status === 503 || status === 504;
  }

  // Network error or proxy timeout before receiving an HTTP response
  return true;
}

export function cancellableSleep(ms, signal) {
  if (ms <= 0) {
    return Promise.resolve();
  }
  if (signal?.aborted) {
    const cancelErr = new Error('Canceled');
    cancelErr.name = 'CanceledError';
    return Promise.reject(cancelErr);
  }

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
      resolve();
    }, ms);

    function onAbort() {
      clearTimeout(timer);
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
      const cancelErr = new Error('Canceled');
      cancelErr.name = 'CanceledError';
      reject(cancelErr);
    }

    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * Executes an idempotent GET analysis request with at most 1 controlled
 * automatic retry on transient network / 502 / 503 / 504 errors.
 */
export async function executeIdempotentAnalysisGet({
  requestFn,
  signal,
  maxRetries = 1,
  backoffMs = 600,
  sleepFn = cancellableSleep,
} = {}) {
  const safeMaxRetries = Math.min(Math.max(0, Number(maxRetries) || 0), 1);
  let attempt = 0;

  while (true) {
    if (signal?.aborted) {
      const cancelErr = new Error('Canceled');
      cancelErr.name = 'CanceledError';
      throw cancelErr;
    }

    try {
      return await requestFn(signal, attempt);
    } catch (err) {
      const canRetry =
        attempt < safeMaxRetries && isTransientAnalysisGetError(err, signal);
      if (!canRetry) {
        throw err;
      }
      attempt += 1;
      await sleepFn(backoffMs, signal);
    }
  }
}

export function getSafeAiErrorMessage(err) {
  const status = err?.response?.status;
  const serverStatus = err?.response?.data?.status;
  const serverMessage = err?.response?.data?.message;

  if (status === 401) {
    return 'Your session has expired. Please sign in again to continue.';
  }
  if (status === 429 || serverStatus === 'RATE_LIMITED' || serverStatus === 'QUOTA_EXCEEDED') {
    return (
      serverMessage ||
      'Too many AI requests right now. Please wait a minute and try again.'
    );
  }
  if (
    status === 504 ||
    serverStatus === 'AGENT_TIMEOUT' ||
    err?.code === 'ECONNABORTED'
  ) {
    return 'The AI assistant took too long to respond. Please try again.';
  }
  if (
    status === 503 ||
    serverStatus === 'MISSING_GEMINI_CONFIG' ||
    serverStatus === 'MODEL_UNAVAILABLE'
  ) {
    return 'PlaceVault AI is temporarily unavailable. Please try again later.';
  }
  if (status === 400 && serverMessage) {
    return serverMessage;
  }
  if (status === 404) {
    return 'This company is currently unavailable for AI assistance.';
  }
  return 'Unable to reach PlaceVault AI right now. Please try again.';
}

/**
 * Pure state helpers for Ask AI message retry without duplicating student messages.
 */
export function appendPendingUserQuestion(messages, questionText, messageId = createChatMessageId('user')) {
  const nextMessage = {
    id: messageId,
    role: 'user',
    text: questionText,
    status: 'pending',
    error: null,
  };
  return {
    messageId: nextMessage.id,
    messages: [...messages, nextMessage],
  };
}

export function markUserMessageRetrying(messages, targetMessageId) {
  return messages.map((msg) =>
    msg.id === targetMessageId && msg.role === 'user'
      ? { ...msg, status: 'retrying', error: null }
      : msg
  );
}

export function markUserMessageFailed(messages, targetMessageId, errorMessage) {
  return messages.map((msg) =>
    msg.id === targetMessageId && msg.role === 'user'
      ? { ...msg, status: 'failed', error: errorMessage || 'Unable to reach PlaceVault AI right now.' }
      : msg
  );
}

export function attachAssistantReplyToQuestion(
  messages,
  targetMessageId,
  assistantReply,
  replyId = createChatMessageId('ai')
) {
  const next = [];
  let inserted = false;

  for (const msg of messages) {
    // Drop any previous stale reply linked to the same user message if one exists
    if (msg.role === 'assistant' && msg.replyToId === targetMessageId) {
      continue;
    }

    if (msg.id === targetMessageId && msg.role === 'user') {
      next.push({
        ...msg,
        status: 'sent',
        error: null,
      });
      next.push({
        id: replyId,
        replyToId: targetMessageId,
        role: 'assistant',
        text: assistantReply.text,
        sources: assistantReply.sources || [],
        activities: assistantReply.activities || [],
      });
      inserted = true;
    } else {
      next.push(msg);
    }
  }

  return inserted ? next : messages;
}
