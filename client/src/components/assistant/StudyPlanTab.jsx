import { useState } from 'react';
import SafeMarkdownText from './SafeMarkdownText';

const LANGUAGE_OPTIONS = ['Java', 'Python', 'C++', 'C', 'JavaScript', 'No preference'];

const TOPIC_OPTIONS = [
  'Aptitude',
  'Logical Reasoning',
  'Verbal Ability',
  'Arrays',
  'Strings',
  'DSA',
  'OOPS',
  'DBMS',
  'SQL',
  'Operating Systems',
  'Computer Networks',
  'Projects',
  'HR Interview',
  'Coding',
];

export default function StudyPlanTab({
  companyName,
  preferences,
  onChangePreferences,
  studyPlanData,
  loading,
  error,
  onGeneratePlan,
}) {
  const [validationError, setValidationError] = useState(null);
  const [expandedDay, setExpandedDay] = useState(1);
  const [weakSelect, setWeakSelect] = useState('');
  const [strongSelect, setStrongSelect] = useState('');

  const addTopic = (field, topic) => {
    if (!topic) return;
    const otherField = field === 'weakTopics' ? 'strongTopics' : 'weakTopics';
    const currentList = preferences[field] || [];
    const otherList = preferences[otherField] || [];

    if (currentList.includes(topic) || otherList.includes(topic)) {
      return;
    }

    onChangePreferences({
      ...preferences,
      [field]: [...currentList, topic],
    });
  };

  const removeTopic = (field, topic) => {
    onChangePreferences({
      ...preferences,
      [field]: (preferences[field] || []).filter((t) => t !== topic),
    });
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    setValidationError(null);

    const days = Number(preferences.daysAvailable);
    const hours = Number(preferences.hoursPerDay);

    if (!Number.isInteger(days) || days < 1 || days > 30) {
      setValidationError('Number of days must be a whole number between 1 and 30.');
      return;
    }
    if (!Number.isFinite(hours) || hours < 0.5 || hours > 12) {
      setValidationError('Hours per day must be between 0.5 and 12.');
      return;
    }

    const weakSet = new Set((preferences.weakTopics || []).map((t) => t.toLowerCase()));
    const overlap = (preferences.strongTopics || []).find((t) => weakSet.has(t.toLowerCase()));
    if (overlap) {
      setValidationError(`"${overlap}" cannot be in both focus areas and strong topics.`);
      return;
    }

    setExpandedDay(1);
    onGeneratePlan(preferences);
  };

  const availableForWeak = TOPIC_OPTIONS.filter(
    (t) =>
      !(preferences.weakTopics || []).includes(t) &&
      !(preferences.strongTopics || []).includes(t)
  );
  const availableForStrong = TOPIC_OPTIONS.filter(
    (t) =>
      !(preferences.strongTopics || []).includes(t) &&
      !(preferences.weakTopics || []).includes(t)
  );

  const plan = studyPlanData?.studyPlan || null;
  const totalHours = plan
    ? Number((plan.totalPlannedMinutes / 60).toFixed(1))
    : 0;

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* LEFT COLUMN: Preferences */}
      <form onSubmit={handleSubmit} className="space-y-4 lg:col-span-5">
        <h3 className="text-base font-bold text-slate-900 sm:text-lg">
          Your preferences
        </h3>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label
              htmlFor="pv-plan-days"
              className="block text-xs font-semibold text-slate-800"
            >
              Days (1–30)
            </label>
            <input
              id="pv-plan-days"
              type="number"
              min={1}
              max={30}
              step={1}
              value={preferences.daysAvailable}
              onChange={(e) =>
                onChangePreferences({
                  ...preferences,
                  daysAvailable: e.target.value === '' ? '' : Number(e.target.value),
                })
              }
              className="mt-1.5 w-full rounded-xl border border-vault-border bg-white px-3 py-2 text-sm text-gray-800 focus:border-vault-accent focus:outline-none focus:ring-2 focus:ring-vault-accent/25"
            />
          </div>

          <div>
            <label
              htmlFor="pv-plan-hours"
              className="block text-xs font-semibold text-slate-800"
            >
              Hours per day (0.5–12)
            </label>
            <input
              id="pv-plan-hours"
              type="number"
              min={0.5}
              max={12}
              step={0.5}
              value={preferences.hoursPerDay}
              onChange={(e) =>
                onChangePreferences({
                  ...preferences,
                  hoursPerDay: e.target.value === '' ? '' : Number(e.target.value),
                })
              }
              className="mt-1.5 w-full rounded-xl border border-vault-border bg-white px-3 py-2 text-sm text-gray-800 focus:border-vault-accent focus:outline-none focus:ring-2 focus:ring-vault-accent/25"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="pv-plan-lang"
            className="block text-xs font-semibold text-slate-800"
          >
            Language
          </label>
          <select
            id="pv-plan-lang"
            value={preferences.preferredLanguage || 'No preference'}
            onChange={(e) =>
              onChangePreferences({
                ...preferences,
                preferredLanguage: e.target.value,
              })
            }
            className="mt-1.5 w-full rounded-xl border border-vault-border bg-white px-3 py-2 text-sm text-gray-800 focus:border-vault-accent focus:outline-none focus:ring-2 focus:ring-vault-accent/25"
          >
            {LANGUAGE_OPTIONS.map((lang) => (
              <option key={lang} value={lang}>
                {lang}
              </option>
            ))}
          </select>
        </div>

        {/* Focus areas / Weak topics */}
        <div>
          <label
            htmlFor="pv-weak-select"
            className="block text-xs font-semibold text-slate-800"
          >
            Focus areas (weak topics)
          </label>
          <div className="mt-1.5 rounded-xl border border-vault-border bg-white p-2">
            {(preferences.weakTopics || []).length > 0 && (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {preferences.weakTopics.map((topic) => (
                  <span
                    key={topic}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-vault-bg px-2.5 py-1 text-xs font-semibold text-[#6D28D9]"
                  >
                    <span>{topic}</span>
                    <button
                      type="button"
                      aria-label={`Remove ${topic} from focus areas`}
                      onClick={() => removeTopic('weakTopics', topic)}
                      className="text-[#6D28D9]/80 hover:text-slate-900"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
            <select
              id="pv-weak-select"
              value={weakSelect}
              onChange={(e) => {
                addTopic('weakTopics', e.target.value);
                setWeakSelect('');
              }}
              className="w-full bg-transparent px-1 py-0.5 text-xs text-slate-600 focus:outline-none"
            >
              <option value="">+ Add a focus area...</option>
              {availableForWeak.map((topic) => (
                <option key={topic} value={topic}>
                  {topic}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Strong topics (optional) */}
        <div>
          <label
            htmlFor="pv-strong-select"
            className="block text-xs font-semibold text-slate-800"
          >
            Strong topics (optional)
          </label>
          <div className="mt-1.5 rounded-xl border border-vault-border bg-white p-2">
            {(preferences.strongTopics || []).length > 0 && (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {preferences.strongTopics.map((topic) => (
                  <span
                    key={topic}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-800"
                  >
                    <span>{topic}</span>
                    <button
                      type="button"
                      aria-label={`Remove ${topic} from strong topics`}
                      onClick={() => removeTopic('strongTopics', topic)}
                      className="text-slate-600 hover:text-slate-900"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
            <select
              id="pv-strong-select"
              value={strongSelect}
              onChange={(e) => {
                addTopic('strongTopics', e.target.value);
                setStrongSelect('');
              }}
              className="w-full bg-transparent px-1 py-0.5 text-xs text-slate-600 focus:outline-none"
            >
              <option value="">+ Add a strong topic...</option>
              {availableForStrong.map((topic) => (
                <option key={topic} value={topic}>
                  {topic}
                </option>
              ))}
            </select>
          </div>
        </div>

        {(validationError || error) && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
            {validationError || error}
          </div>
        )}

        <button
          type="submit"
          disabled={loading}
          className="w-full rounded-xl bg-vault-primary px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-vault-primaryHover disabled:cursor-not-allowed disabled:opacity-60"
        >
          {loading
            ? 'Generating plan...'
            : plan
              ? 'Regenerate plan'
              : 'Generate plan'}
        </button>
      </form>

      {/* RIGHT COLUMN: Schedule Output */}
      <div className="lg:col-span-7">
        {loading ? (
          <div className="flex h-full min-h-[260px] flex-col items-center justify-center rounded-2xl border border-vault-border bg-vault-surface/60 p-8 text-center">
            <div className="h-9 w-9 animate-spin rounded-full border-2 border-vault-primary border-t-transparent" />
            <p className="mt-3 text-sm font-semibold text-slate-900">
              Building your personalized {companyName} study plan...
            </p>
            <p className="mt-1 text-xs text-slate-600">
              Allocating time across weak areas, recruitment rounds, and senior topic frequencies
            </p>
          </div>
        ) : !plan ? (
          <div className="flex h-full min-h-[260px] flex-col items-center justify-center rounded-2xl border border-dashed border-vault-border bg-vault-surface/60 p-8 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-vault-bg text-[#6D28D9]">
              <svg
                className="h-5 w-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                <line x1="16" y1="2" x2="16" y2="6" />
                <line x1="8" y1="2" x2="8" y2="6" />
                <line x1="3" y1="10" x2="21" y2="10" />
              </svg>
            </div>
            <h4 className="mt-3 text-sm font-bold text-slate-900">
              Build your {companyName} preparation roadmap
            </h4>
            <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-slate-700">
              Set your available days, daily hours, preferred language, and focus areas on the left,
              then click <span className="font-semibold text-[#6D28D9]">Generate plan</span> to
              get a realistic day-by-day schedule.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <h3 className="text-base font-bold text-slate-900 sm:text-lg">
                {plan.daysAvailable}-day plan
              </h3>
              <span className="rounded-full bg-vault-bg px-3 py-0.5 text-xs font-semibold text-[#6D28D9]">
                {totalHours} {totalHours === 1 ? 'hour' : 'hours'} total
              </span>
            </div>

            <div className="space-y-2.5">
              {plan.days.map((dayObj) => {
                const isExpanded = expandedDay === dayObj.day;
                const summaryTopics = dayObj.topics.slice(0, 2).join(' & ');

                return (
                  <div
                    key={dayObj.day}
                    className={`overflow-hidden rounded-xl border transition ${
                      isExpanded
                        ? 'border-vault-accent/70 bg-white shadow-sm'
                        : 'border-vault-border bg-white'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedDay(isExpanded ? null : dayObj.day)}
                      aria-expanded={isExpanded}
                      className={`flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition ${
                        isExpanded ? 'bg-vault-surface' : 'hover:bg-vault-surface/50'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="shrink-0 text-sm font-bold text-[#6D28D9]">
                          Day {dayObj.day}
                        </span>
                        <span className="truncate text-sm font-semibold text-slate-800">
                          {summaryTopics}
                        </span>
                      </div>
                      <svg
                        className={`h-4 w-4 shrink-0 text-slate-600 transition-transform ${
                          isExpanded ? 'rotate-180' : ''
                        }`}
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

                    {isExpanded && (
                      <div className="border-t border-vault-bg px-4 py-3">
                        <ul className="space-y-2">
                          {dayObj.activities.map((act, actIdx) => (
                            <li
                              key={`${dayObj.day}-${actIdx}`}
                              className="flex items-start gap-3 text-sm"
                            >
                              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-vault-primary" />
                              <span className="w-14 shrink-0 tabular-nums font-semibold text-slate-900">
                                {act.durationMinutes} min
                              </span>
                              <span className="text-gray-800">{act.activity}</span>
                            </li>
                          ))}
                        </ul>
                        {dayObj.dailyObjective && (
                          <p className="mt-2.5 border-t border-vault-bg pt-2 text-xs text-slate-600">
                            Objective: {dayObj.dailyObjective}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {plan.disclaimer && (
              <p className="text-xs text-slate-600">{plan.disclaimer}</p>
            )}

            {studyPlanData?.answer && (
              <div className="rounded-xl border border-vault-border bg-vault-surface/60 p-3.5">
                <p className="text-xs font-bold uppercase tracking-wide text-[#6D28D9]">
                  Recommended Strategy
                </p>
                <div className="mt-1">
                  <SafeMarkdownText text={studyPlanData.answer} />
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
