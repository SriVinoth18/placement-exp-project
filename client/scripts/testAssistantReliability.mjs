import assert from 'node:assert/strict';
import {
  AI_REQUEST_TIMEOUTS,
  appendPendingUserQuestion,
  attachAssistantReplyToQuestion,
  executeIdempotentAnalysisGet,
  getSafeAiErrorMessage,
  isTransientAnalysisGetError,
  markUserMessageFailed,
  markUserMessageRetrying,
} from '../src/services/aiRequestHelper.js';
import { parseMarkdownBlocks } from '../src/components/assistant/markdownParser.js';

async function runAssistantReliabilityTests() {
  // 1. Coordinated timeout budgets exceed backend caps gracefully
  assert.ok(AI_REQUEST_TIMEOUTS.analysis >= 30000);
  assert.ok(AI_REQUEST_TIMEOUTS.insights >= 25000);
  assert.ok(AI_REQUEST_TIMEOUTS.ask >= 65000);
  assert.ok(AI_REQUEST_TIMEOUTS.plan >= 65000);
  console.log('[PASS] 1. Coordinated AI request timeout budgets');

  // 2. Ask AI retry reuses the original message without duplicating student bubbles
  {
    let messages = [];
    const q1 = appendPendingUserQuestion(messages, 'What coding questions did seniors report?', 'msg-1');
    messages = q1.messages;
    assert.equal(messages.length, 1);
    assert.equal(messages[0].status, 'pending');

    // Simulate timeout failure on Q1
    messages = markUserMessageFailed(messages, 'msg-1', 'The AI assistant took too long to respond. Please try again.');
    assert.equal(messages.length, 1);
    assert.equal(messages[0].status, 'failed');
    assert.ok(messages[0].error.includes('took too long'));

    // Student asks another different question Q2 in between and Q2 succeeds
    const q2 = appendPendingUserQuestion(messages, 'What are the recruitment rounds?', 'msg-2');
    messages = attachAssistantReplyToQuestion(
      q2.messages,
      'msg-2',
      { text: 'There are 3 rounds.', sources: [], activities: [] },
      'ai-2'
    );
    assert.equal(messages.length, 3); // msg-1 (failed), msg-2 (sent), ai-2

    // Now click Retry on msg-1
    messages = markUserMessageRetrying(messages, 'msg-1');
    assert.equal(messages[0].status, 'retrying');
    assert.equal(messages[0].error, null);
    assert.equal(messages.filter((m) => m.role === 'user').length, 2, 'Retry must NOT create duplicate user message');

    // Retry succeeds -> answer attaches directly after msg-1
    messages = attachAssistantReplyToQuestion(
      messages,
      'msg-1',
      { text: 'Longest palindromic substring [S1].', sources: [{ sourceId: 'S1' }], activities: [] },
      'ai-1'
    );
    assert.equal(messages.length, 4);
    assert.deepEqual(
      messages.map((m) => m.id),
      ['msg-1', 'ai-1', 'msg-2', 'ai-2']
    );
    assert.equal(messages[0].status, 'sent');
    assert.equal(messages[0].error, null);

    // Asking the same question intentionally later in a successful conversation is still allowed
    const q3 = appendPendingUserQuestion(messages, 'What coding questions did seniors report?', 'msg-3');
    messages = q3.messages;
    assert.equal(messages.length, 5);
    assert.equal(messages[4].id, 'msg-3');
  }
  console.log('[PASS] 2. Non-duplicate Ask AI retry preserves original message & intentional repeat capability');

  // 3. Safe idempotent analysis GET performs at most 1 automatic retry for transient errors
  {
    let calls = 0;
    const result = await executeIdempotentAnalysisGet({
      backoffMs: 5,
      requestFn: async () => {
        calls += 1;
        if (calls === 1) {
          const transient = new Error('Bad Gateway');
          transient.response = { status: 502 };
          throw transient;
        }
        return { success: true, topicStatistics: [] };
      },
    });
    assert.equal(calls, 2);
    assert.equal(result.success, true);

    // Stops after max 1 retry if transient error persists
    let persistentCalls = 0;
    await assert.rejects(
      () =>
        executeIdempotentAnalysisGet({
          backoffMs: 5,
          requestFn: async () => {
            persistentCalls += 1;
            const err503 = new Error('Service Unavailable');
            err503.response = { status: 503 };
            throw err503;
          },
        }),
      /Service Unavailable/
    );
    assert.equal(persistentCalls, 2);
  }
  console.log('[PASS] 3. Idempotent GET retries at most once on transient 502/503/504/network errors');

  // 4. Never retries 429 rate-limit / quota, 401 auth, or 400 validation errors
  {
    for (const status of [400, 401, 403, 404, 429]) {
      let calls = 0;
      const err = new Error(`HTTP ${status}`);
      err.response = { status, data: { status: status === 429 ? 'RATE_LIMITED' : 'ERROR' } };
      assert.equal(isTransientAnalysisGetError(err), false, `HTTP ${status} must not be transient`);

      await assert.rejects(
        () =>
          executeIdempotentAnalysisGet({
            backoffMs: 5,
            requestFn: async () => {
              calls += 1;
              throw err;
            },
          }),
        new RegExp(`HTTP ${status}`)
      );
      assert.equal(calls, 1, `HTTP ${status} must never be retried`);
    }
    const rateLimitMsg = getSafeAiErrorMessage({
      response: { status: 429, data: { status: 'QUOTA_EXCEEDED', message: 'Quota exceeded.' } },
    });
    assert.equal(rateLimitMsg, 'Quota exceeded.');
  }
  console.log('[PASS] 4. No automatic retries on 429 quota, 401 auth, or 400/403/404 responses');

  // 5. Aborting during retry backoff (e.g. company switch or sign-out) cancels cleanly
  {
    const controller = new AbortController();
    let calls = 0;
    const promise = executeIdempotentAnalysisGet({
      signal: controller.signal,
      backoffMs: 200,
      requestFn: async () => {
        calls += 1;
        throw new Error('Network Reset'); // transient !response
      },
    });
    setTimeout(() => controller.abort(), 20);
    await assert.rejects(() => promise, (err) => err?.name === 'CanceledError');
    assert.equal(calls, 1, 'Aborted request must not execute retry after company switch/cancel');
  }
  console.log('[PASS] 5. Cancellation during transient retry aborts cleanly on company switch');

  // 6. Study strategy Markdown parser handles unexpected table blocks & strips raw |:---| syntax
  {
    const strategyWithUnexpectedTable = [
      'General Recommendation: Focus on your weak areas early.',
      '',
      '| Day | Daily Objective | Focus Topics |',
      '|:----|:----|:----|',
      '| Day 1 | Core practice | Arrays, Aptitude |',
      '|:----|',
    ].join('\n');

    const blocks = parseMarkdownBlocks(strategyWithUnexpectedTable);
    const tableBlock = blocks.find((b) => b.type === 'table');
    assert.ok(tableBlock, 'Markdown table should parse into structured table block');
    assert.deepEqual(tableBlock.headers, ['Day', 'Daily Objective', 'Focus Topics']);
    assert.deepEqual(tableBlock.rows, [['Day 1', 'Core practice', 'Arrays, Aptitude']]);

    // Ensure no block contains raw |:---| separator syntax as plain paragraph
    const serialized = JSON.stringify(blocks);
    assert.equal(serialized.includes(':----'), false, 'Raw |:---| separator must not leak into rendered blocks');
  }
  console.log('[PASS] 6. Markdown parser converts tables cleanly and suppresses raw separator syntax');

  console.log('All 6 assistant reliability checks passed.');
}

runAssistantReliabilityTests().catch((err) => {
  console.error('Assistant reliability test failed:', err);
  process.exit(1);
});
