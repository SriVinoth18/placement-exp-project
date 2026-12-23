import { useEffect, useRef, useState } from 'react';
import SafeMarkdownText from './SafeMarkdownText';

const SUGGESTED_QUESTIONS = [
  'What coding questions did seniors report?',
  'What are the recruitment rounds?',
  'What topics should I prepare?',
  'What HR questions were asked?',
];

export default function AskAiTab({
  companyName,
  messages,
  loading,
  retryingMessageId = null,
  loadingStage = 'Searching placement experiences...',
  onSendQuestion,
  onRetryQuestion,
  onOpenSource,
  openingSourceId,
}) {
  const [input, setInput] = useState('');
  const scrollRef = useRef(null);
  const isBusy = loading || Boolean(retryingMessageId);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, loading, retryingMessageId]);

  const handleSubmit = (e) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isBusy) return;
    setInput('');
    onSendQuestion(trimmed);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  return (
    <div className="flex flex-col">
      {/* Scrollable Chat History */}
      <div
        ref={scrollRef}
        className="max-h-[420px] min-h-[220px] space-y-5 overflow-y-auto px-1 py-2"
      >
        {messages.length === 0 && !loading && (
          <div className="rounded-xl border border-vault-bg bg-vault-surface/70 p-4 sm:p-5">
            <div className="flex items-start gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-vault-bg text-[#6D28D9]">
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z" />
                </svg>
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-slate-900">PlaceVault AI</p>
                <p className="mt-1 text-sm leading-relaxed text-slate-700">
                  Ask me about {companyName}&apos;s recruitment rounds, senior experiences and
                  preparation strategies.
                </p>
                <div className="mt-3.5 flex flex-wrap gap-2">
                  {SUGGESTED_QUESTIONS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      disabled={isBusy}
                      onClick={() => onSendQuestion(q)}
                      className="rounded-xl border border-vault-border bg-white px-3 py-1.5 text-left text-xs font-medium text-[#6D28D9] shadow-sm transition hover:border-vault-accent hover:bg-vault-bg/60 disabled:opacity-50"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {messages.map((msg) => {
          if (msg.role === 'user') {
            const isFailed = msg.status === 'failed';
            const isRetrying = msg.status === 'retrying' || retryingMessageId === msg.id;

            return (
              <div key={msg.id} className="flex flex-col items-end gap-1.5">
                <div className="max-w-[85%] rounded-2xl bg-vault-primary px-4 py-2.5 text-sm font-medium text-white shadow-sm sm:max-w-[75%]">
                  <p className="whitespace-pre-wrap break-words">{msg.text}</p>
                </div>

                {isFailed && msg.error && (
                  <div className="flex max-w-[85%] flex-wrap items-center justify-end gap-2.5 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 sm:max-w-[75%]">
                    <span className="font-medium">{msg.error}</span>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => onRetryQuestion?.(msg.id)}
                      className="rounded-lg border border-vault-border bg-white px-2.5 py-1 text-xs font-semibold text-[#6D28D9] shadow-sm transition hover:bg-vault-surface disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Retry
                    </button>
                  </div>
                )}

                {isRetrying && (
                  <span className="text-[11px] font-medium text-[#6D28D9]">
                    Retrying this question...
                  </span>
                )}
              </div>
            );
          }

          return (
            <div key={msg.id} className="flex items-start gap-3">
              <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-vault-bg text-[#6D28D9]">
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z" />
                </svg>
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-bold text-slate-900">PlaceVault AI</p>
                <div className="mt-1">
                  <SafeMarkdownText
                    text={msg.text}
                    sources={msg.sources || []}
                    onOpenSource={onOpenSource}
                  />
                </div>

                {/* Source citations */}
                {Array.isArray(msg.sources) && msg.sources.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {msg.sources.map((src) => {
                      const isOpening = openingSourceId === src.sourceId;
                      return (
                        <button
                          key={src.sourceId}
                          type="button"
                          onClick={() => onOpenSource(src)}
                          disabled={isOpening}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-vault-border bg-vault-surface px-2.5 py-1 text-xs font-medium text-[#6D28D9] transition hover:border-vault-accent hover:bg-vault-bg disabled:opacity-60"
                        >
                          <svg
                            className="h-3.5 w-3.5 shrink-0"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                            <polyline points="14 2 14 8 20 8" />
                          </svg>
                          <span>
                            {src.sourceId} · {src.label || `${src.companyName} experience · Page ${src.pageNumber}`}
                          </span>
                          <svg
                            className="h-3 w-3 shrink-0"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <line x1="7" y1="17" x2="17" y2="7" />
                            <polyline points="7 7 17 7 17 17" />
                          </svg>
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Executed backend agent activities */}
                {Array.isArray(msg.activities) && msg.activities.length > 0 && (
                  <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1">
                    {msg.activities.map((act, idx) => (
                      <div
                        key={`${act.toolName}-${idx}`}
                        className="inline-flex items-center gap-1.5 text-xs text-slate-600"
                      >
                        <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-emerald-50 text-emerald-700">
                          <svg
                            className="h-3 w-3"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                        </span>
                        <span>{act.label}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {isBusy && (
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-vault-bg text-[#6D28D9]">
              <svg className="h-4 w-4 animate-pulse" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z" />
              </svg>
            </div>
            <div className="pt-1">
              <p className="text-sm font-bold text-slate-900">PlaceVault AI</p>
              <div className="mt-1.5 flex items-center gap-1.5 text-xs text-slate-600">
                <span className="inline-block h-2 w-2 animate-bounce rounded-full bg-vault-accent" />
                <span className="inline-block h-2 w-2 animate-bounce rounded-full bg-vault-accent [animation-delay:150ms]" />
                <span className="inline-block h-2 w-2 animate-bounce rounded-full bg-vault-accent [animation-delay:300ms]" />
                <span className="ml-1">{loadingStage}</span>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Rounded Input Bar */}
      <form
        onSubmit={handleSubmit}
        className="mt-4 flex items-end gap-2 rounded-xl border border-vault-border bg-white p-2 shadow-sm transition focus-within:border-vault-accent focus-within:ring-2 focus-within:ring-vault-accent/25"
      >
        <label htmlFor="placevault-ask-input" className="sr-only">
          Ask about {companyName}
        </label>
        <textarea
          id="placevault-ask-input"
          rows={1}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={isBusy}
          maxLength={1000}
          placeholder={`Ask about ${companyName}...`}
          className="max-h-28 min-h-[36px] flex-1 resize-none bg-transparent px-2.5 py-1.5 text-sm text-gray-800 placeholder:text-slate-500 focus:outline-none disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={isBusy || !input.trim()}
          aria-label="Send question"
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-vault-primary text-white shadow-sm transition hover:bg-vault-primaryHover disabled:cursor-not-allowed disabled:opacity-45"
        >
          <svg
            className="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <line x1="22" y1="2" x2="11" y2="13" />
            <polygon points="22 2 15 22 11 13 2 9 22 2" />
          </svg>
        </button>
      </form>
    </div>
  );
}
