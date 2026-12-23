import { useState } from 'react';
import SafeMarkdownText from './SafeMarkdownText';

const INITIAL_TOPICS_VISIBLE = 6;

function CategoryIcon({ category }) {
  switch (category) {
    case 'Coding':
      return (
        <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="16 18 22 12 16 6" />
          <polyline points="8 6 2 12 8 18" />
        </svg>
      );
    case 'HR':
      return (
        <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </svg>
      );
    case 'Technical':
      return (
        <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="4" y="4" width="16" height="16" rx="2" />
          <rect x="9" y="9" width="6" height="6" />
          <line x1="9" y1="1" x2="9" y2="4" />
          <line x1="15" y1="1" x2="15" y2="4" />
          <line x1="9" y1="20" x2="9" y2="23" />
          <line x1="15" y1="20" x2="15" y2="23" />
        </svg>
      );
    case 'Logical Reasoning':
      return (
        <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
          <line x1="12" y1="17" x2="12.01" y2="17" />
        </svg>
      );
    case 'Verbal Ability':
      return (
        <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
          <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
        </svg>
      );
    case 'Aptitude':
      return (
        <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="4" y="2" width="16" height="20" rx="2" />
          <line x1="8" y1="6" x2="16" y2="6" />
          <line x1="8" y1="11" x2="16" y2="11" />
          <line x1="8" y1="16" x2="12" y2="16" />
        </svg>
      );
    default:
      return (
        <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
        </svg>
      );
  }
}

export default function ExperienceAnalysisTab({
  companyName,
  analysis,
  loading,
  error,
  onRefresh,
  insightsState,
  onLoadInsights,
  onOpenSource,
  openingSourceId,
}) {
  const [showAllTopics, setShowAllTopics] = useState(false);
  const [showSources, setShowSources] = useState(false);
  const [showInsights, setShowInsights] = useState(false);

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-14 text-center">
        <div className="h-9 w-9 animate-spin rounded-full border-2 border-vault-primary border-t-transparent" />
        <p className="mt-3 text-sm font-medium text-slate-900">
          Analysing {companyName} senior placement experiences...
        </p>
        <p className="mt-1 text-xs text-slate-600">
          Computing deterministic topic frequencies and extracting reported questions
        </p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-700">
        <p className="font-semibold">Unable to complete experience analysis</p>
        <p className="mt-1">{error}</p>
        <button
          type="button"
          onClick={onRefresh}
          className="mt-3 rounded-lg bg-white px-3.5 py-1.5 text-xs font-semibold text-[#6D28D9] shadow-sm ring-1 ring-red-200 transition hover:bg-vault-surface"
        >
          Try again
        </button>
      </div>
    );
  }

  if (!analysis) {
    return (
      <div className="py-10 text-center">
        <p className="text-sm text-slate-700">
          Click below to analyse {companyName} senior placement experiences.
        </p>
        <button
          type="button"
          onClick={onRefresh}
          className="mt-3 rounded-xl bg-vault-primary px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-vault-primaryHover"
        >
          Analyse experiences
        </button>
      </div>
    );
  }

  const topics = analysis.topicStatistics || [];
  const visibleTopics = showAllTopics ? topics : topics.slice(0, INITIAL_TOPICS_VISIBLE);
  const reportedGroups = analysis.reportedQuestions || [];
  const sources = analysis.sources || [];
  const coverage = analysis.coverage || {};
  const eligibleCount = coverage.eligibleExperiences || 0;
  const hasPartialCoverage =
    (coverage.failedExperiences || 0) > 0 || (coverage.excludedExperiences || 0) > 0;

  const handleToggleInsights = () => {
    const nextOpen = !showInsights;
    setShowInsights(nextOpen);
    if (nextOpen && !insightsState?.data && !insightsState?.loading) {
      onLoadInsights?.();
    }
  };

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* LEFT COLUMN: Topics mentioned */}
        <div className="lg:col-span-5 lg:border-r lg:border-vault-bg lg:pr-6">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="text-base font-bold text-slate-900 sm:text-lg">
                Topics mentioned
              </h3>
              <p className="mt-0.5 text-xs text-slate-600">
                {eligibleCount} senior {eligibleCount === 1 ? 'experience' : 'experiences'}
              </p>
            </div>
            <button
              type="button"
              onClick={onRefresh}
              title="Refresh analysis"
              className="inline-flex items-center gap-1 rounded-lg border border-vault-border bg-white px-2.5 py-1 text-xs font-medium text-[#6D28D9] transition hover:border-vault-accent hover:bg-vault-surface"
            >
              <svg
                className="h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polyline points="23 4 23 10 17 10" />
                <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
              </svg>
              Refresh
            </button>
          </div>

          {topics.length === 0 ? (
            <div className="mt-4 rounded-xl border border-vault-border bg-vault-surface p-4 text-xs leading-relaxed text-slate-700">
              No eligible senior PDF topic statistics are available for {companyName} yet.
            </div>
          ) : (
            <div className="mt-4 space-y-3">
              {visibleTopics.map((item) => {
                const widthPct = Math.min(100, Math.max(4, Number(item.percentage || 0)));
                return (
                  <div
                    key={item.topic}
                    className="grid grid-cols-[minmax(122px,148px)_1fr_auto] items-center gap-3"
                  >
                    <span className="text-xs font-semibold leading-snug text-slate-800 sm:text-sm">
                      {item.topic}
                    </span>
                    <div className="h-2.5 w-full overflow-hidden rounded-full bg-vault-bg">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-vault-primary to-vault-accent transition-all duration-300"
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                    <span className="tabular-nums text-xs font-medium text-slate-700">
                      {item.mentionCount}/{item.totalExperiences}
                    </span>
                  </div>
                );
              })}

              {topics.length > INITIAL_TOPICS_VISIBLE && (
                <button
                  type="button"
                  onClick={() => setShowAllTopics((prev) => !prev)}
                  className="mt-1 text-xs font-semibold text-[#6D28D9] hover:text-vault-primaryHover"
                >
                  {showAllTopics
                    ? 'Show fewer topics'
                    : `Show more (${topics.length - INITIAL_TOPICS_VISIBLE} more)`}
                </button>
              )}
            </div>
          )}

          {hasPartialCoverage && (
            <p className="mt-3 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900">
              Partial coverage: {coverage.failedExperiences || 0} unreadable/OCR and{' '}
              {coverage.excludedExperiences || 0} privacy-excluded experiences were omitted.
            </p>
          )}

          <p className="mt-4 text-xs text-slate-600">
            Mentions reflect past experiences only.
          </p>
        </div>

        {/* RIGHT COLUMN: Reported questions */}
        <div className="lg:col-span-7">
          <h3 className="text-base font-bold text-slate-900 sm:text-lg">
            Reported questions
          </h3>

          {reportedGroups.length === 0 ? (
            <div className="mt-4 rounded-xl border border-vault-border bg-vault-surface p-4 text-sm text-slate-700">
              {eligibleCount === 0
                ? `No sanitized placement experience PDFs are available for ${companyName} yet.`
                : 'No structured interview questions could be extracted cleanly from the available PDFs. You can inspect AI Preparation Insights below.'}
            </div>
          ) : (
            <div className="mt-3 divide-y divide-vault-bg">
              {reportedGroups.map((group) => (
                <div key={group.category} className="py-3 first:pt-1 last:pb-1">
                  <div className="flex items-center gap-1.5 text-sm font-bold text-[#6D28D9]">
                    <CategoryIcon category={group.category} />
                    <span>{group.category}</span>
                  </div>
                  <ul className="mt-1.5 space-y-1.5">
                    {group.items.map((item, idx) => (
                      <li
                        key={`${group.category}-${idx}`}
                        className="text-sm leading-relaxed text-gray-800"
                      >
                        <span>{item.text}</span>
                        {item.sourceId && (
                          <button
                            type="button"
                            onClick={() => {
                              const matched = sources.find((s) => s.sourceId === item.sourceId);
                              if (matched) onOpenSource?.(matched);
                            }}
                            className="ml-1.5 inline-flex items-center rounded bg-vault-bg px-1.5 py-0.5 text-[10px] font-semibold text-[#6D28D9] transition hover:bg-vault-border"
                          >
                            {item.sourceId}
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}

          {/* Expandable View sources */}
          {sources.length > 0 && (
            <div className="mt-4">
              <button
                type="button"
                onClick={() => setShowSources((prev) => !prev)}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#6D28D9] transition hover:text-vault-primaryHover"
              >
                <span>View sources ({sources.length})</span>
                <svg
                  className={`h-3.5 w-3.5 transition-transform ${showSources ? 'rotate-180' : ''}`}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>

              {showSources && (
                <div className="mt-2.5 flex flex-wrap gap-2">
                  {sources.map((src) => (
                    <button
                      key={src.sourceId}
                      type="button"
                      onClick={() => onOpenSource(src)}
                      disabled={openingSourceId === src.sourceId}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-vault-border bg-vault-surface px-2.5 py-1 text-xs font-medium text-[#6D28D9] transition hover:border-vault-accent hover:bg-vault-bg disabled:opacity-60"
                    >
                      <span className="font-bold">{src.sourceId}</span>
                      <span>·</span>
                      <span>
                        {src.label || `${src.companyName} Experience · Page ${src.pageNumber}`}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* FULL-WIDTH LAZY AI PREPARATION INSIGHTS BELOW TWO-COLUMN AREA */}
      <div className="rounded-xl border border-vault-border bg-vault-surface/70 p-4">
        <button
          type="button"
          onClick={handleToggleInsights}
          aria-expanded={showInsights}
          className="flex w-full items-center justify-between gap-2 text-left"
        >
          <div className="flex items-center gap-2">
            <svg className="h-4 w-4 text-[#6D28D9]" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z" />
            </svg>
            <span className="text-xs font-bold uppercase tracking-wide text-[#6D28D9]">
              AI Preparation Insights
            </span>
          </div>
          <span className="text-xs font-semibold text-[#6D28D9]">
            {showInsights ? 'Hide' : 'Show'}
          </span>
        </button>

        {showInsights && (
          <div className="mt-3 border-t border-vault-border/70 pt-3">
            {insightsState?.loading ? (
              <div className="flex items-center gap-2.5 py-2 text-xs text-slate-700">
                <div className="h-4 w-4 animate-spin rounded-full border-2 border-vault-primary border-t-transparent" />
                <span>Generating grounded preparation insights for {companyName}...</span>
              </div>
            ) : insightsState?.error ? (
              <div className="flex flex-col gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700 sm:flex-row sm:items-center sm:justify-between">
                <span>{insightsState.error}</span>
                <button
                  type="button"
                  onClick={() => onLoadInsights?.()}
                  className="shrink-0 self-start rounded-md bg-white px-3 py-1 font-semibold text-[#6D28D9] shadow-sm ring-1 ring-red-200 transition hover:bg-vault-surface sm:self-auto"
                >
                  Retry insights
                </button>
              </div>
            ) : insightsState?.data?.insights ? (
              <SafeMarkdownText
                text={insightsState.data.insights}
                sources={insightsState.data.sources || sources}
                onOpenSource={onOpenSource}
              />
            ) : (
              <p className="text-xs text-slate-600">
                No additional preparation insights are available yet.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
