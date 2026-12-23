import { useCallback, useEffect, useRef, useState } from 'react';
import api from '../services/api';
import {
  AI_REQUEST_TIMEOUTS,
  appendPendingUserQuestion,
  attachAssistantReplyToQuestion,
  executeIdempotentAnalysisGet,
  getSafeAiErrorMessage,
  isRequestAborted,
  markUserMessageFailed,
  markUserMessageRetrying,
} from '../services/aiRequestHelper';
import { previewCitationPdf } from '../services/pdfPreview';
import { useAuth } from '../context/AuthContext';
import AskAiTab from './assistant/AskAiTab';
import ExperienceAnalysisTab from './assistant/ExperienceAnalysisTab';
import StudyPlanTab from './assistant/StudyPlanTab';

const DEFAULT_PREFERENCES = {
  daysAvailable: 5,
  hoursPerDay: 3,
  preferredLanguage: 'Java',
  weakTopics: ['Aptitude', 'Arrays'],
  strongTopics: [],
};

const TABS = [
  { id: 'ask', label: 'Ask AI' },
  { id: 'analyse', label: 'Experience analysis' },
  { id: 'plan', label: 'Study plan' },
];

function TabIcon({ id }) {
  if (id === 'ask') {
    return (
      <svg
        className="h-4 w-4 shrink-0"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
    );
  }
  if (id === 'analyse') {
    return (
      <svg
        className="h-4 w-4 shrink-0"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <line x1="18" y1="20" x2="18" y2="10" />
        <line x1="12" y1="20" x2="12" y2="4" />
        <line x1="6" y1="20" x2="6" y2="14" />
      </svg>
    );
  }
  return (
    <svg
      className="h-4 w-4 shrink-0"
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
  );
}

function getSafeClientErrorMessage(err) {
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
  if (status === 504 || serverStatus === 'AGENT_TIMEOUT') {
    return 'The AI assistant took too long to respond. Please try again.';
  }
  if (status === 503 || serverStatus === 'MISSING_GEMINI_CONFIG' || serverStatus === 'MODEL_UNAVAILABLE') {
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

export default function PlaceVaultAssistant({ company }) {
  const { user } = useAuth();
  const userKey = user?.id || user?._id || user?.firebaseUid || 'anon';
  const companyId = company?._id || '';
  const companyName = company?.name || 'this company';

  const [activeTab, setActiveTab] = useState('ask');

  // Ask AI state
  const [askMessages, setAskMessages] = useState([]);
  const [askLoading, setAskLoading] = useState(false);
  const [retryingMessageId, setRetryingMessageId] = useState(null);
  const [askLoadingStage, setAskLoadingStage] = useState('Searching placement experiences...');

  // Experience analysis deterministic state
  const [analysisData, setAnalysisData] = useState(null);
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [analysisError, setAnalysisError] = useState(null);

  // Lazy AI insights state (isolated from deterministic analysis)
  const [insightsState, setInsightsState] = useState({
    loading: false,
    error: null,
    data: null,
  });

  // Study plan state
  const [preferences, setPreferences] = useState(DEFAULT_PREFERENCES);
  const [studyPlanData, setStudyPlanData] = useState(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [planError, setPlanError] = useState(null);

  // Source preview state
  const [openingSourceId, setOpeningSourceId] = useState(null);
  const [sourceError, setSourceError] = useState(null);

  const requestEpochRef = useRef(0);
  const activeCompanyIdRef = useRef(companyId);
  const analysisInFlightRef = useRef(false);
  const insightsInFlightRef = useRef(false);
  const controllersRef = useRef({ ask: null, analyse: null, insights: null, plan: null });

  const abortAllRequests = useCallback(() => {
    for (const key of Object.keys(controllersRef.current)) {
      if (controllersRef.current[key]) {
        controllersRef.current[key].abort();
        controllersRef.current[key] = null;
      }
    }
    analysisInFlightRef.current = false;
    insightsInFlightRef.current = false;
  }, []);

  // Reset all AI state whenever the selected company or authenticated user changes
  useEffect(() => {
    requestEpochRef.current += 1;
    activeCompanyIdRef.current = companyId;
    abortAllRequests();

    setActiveTab('ask');
    setAskMessages([]);
    setAskLoading(false);
    setRetryingMessageId(null);
    setAskLoadingStage('Searching placement experiences...');
    setAnalysisData(null);
    setAnalysisLoading(false);
    setAnalysisError(null);
    setInsightsState({ loading: false, error: null, data: null });
    setPreferences(DEFAULT_PREFERENCES);
    setStudyPlanData(null);
    setPlanLoading(false);
    setPlanError(null);
    setOpeningSourceId(null);
    setSourceError(null);

    return () => {
      abortAllRequests();
    };
  }, [companyId, userKey, abortAllRequests]);

  // Reflect Ask AI stages accurately without fabricating intermediate tool events
  useEffect(() => {
    if (!askLoading && !retryingMessageId) {
      return undefined;
    }

    setAskLoadingStage(
      retryingMessageId
        ? 'Preparing your answer...'
        : 'Searching placement experiences...'
    );

    const timer = setTimeout(() => {
      setAskLoadingStage('Preparing your answer...');
    }, 2500);

    return () => clearTimeout(timer);
  }, [askLoading, retryingMessageId]);

  const executeRequest = useCallback(
    async (channel, requestFn) => {
      if (!companyId) return null;

      if (controllersRef.current[channel]) {
        controllersRef.current[channel].abort();
      }
      const controller = new AbortController();
      controllersRef.current[channel] = controller;

      const callEpoch = requestEpochRef.current;
      const targetCompanyId = companyId;

      const { data } = await requestFn(targetCompanyId, controller.signal);

      if (
        requestEpochRef.current !== callEpoch ||
        activeCompanyIdRef.current !== targetCompanyId
      ) {
        return null;
      }

      if (controllersRef.current[channel] === controller) {
        controllersRef.current[channel] = null;
      }

      return data;
    },
    [companyId]
  );

  const handleSendQuestion = async (questionText) => {
    if (!companyId || askLoading || retryingMessageId) return;

    const callEpoch = requestEpochRef.current;
    let targetMessageId;

    setAskMessages((prev) => {
      const appended = appendPendingUserQuestion(prev, questionText);
      targetMessageId = appended.messageId;
      return appended.messages;
    });
    setAskLoading(true);

    try {
      const data = await executeRequest('ask', (targetId, signal) =>
        api.post(
          `/api/ai/companies/${targetId}/agent`,
          { mode: 'ask', message: questionText },
          { signal, timeout: AI_REQUEST_TIMEOUTS.ask }
        )
      );

      if (!data || requestEpochRef.current !== callEpoch) return;

      const aiText =
        data.answer ||
        data.message ||
        `No matching details were found in the available ${companyName} records.`;

      setAskMessages((prev) =>
        attachAssistantReplyToQuestion(prev, targetMessageId, {
          text: aiText,
          sources: data.sources || [],
          activities: data.activities || [],
        })
      );
    } catch (err) {
      if (isRequestAborted(err) || requestEpochRef.current !== callEpoch) {
        return;
      }
      const errMsg = getSafeAiErrorMessage(err);
      setAskMessages((prev) => markUserMessageFailed(prev, targetMessageId, errMsg));
    } finally {
      if (requestEpochRef.current === callEpoch) {
        setAskLoading(false);
      }
    }
  };

  const handleRetryQuestion = async (messageId) => {
    if (!companyId || askLoading || retryingMessageId) return;

    const failedMsg = askMessages.find(
      (msg) => msg.id === messageId && msg.role === 'user' && msg.status === 'failed'
    );
    if (!failedMsg) return;

    const callEpoch = requestEpochRef.current;
    setRetryingMessageId(messageId);
    setAskMessages((prev) => markUserMessageRetrying(prev, messageId));

    try {
      const data = await executeRequest('ask', (targetId, signal) =>
        api.post(
          `/api/ai/companies/${targetId}/agent`,
          { mode: 'ask', message: failedMsg.text },
          { signal, timeout: AI_REQUEST_TIMEOUTS.ask }
        )
      );

      if (!data || requestEpochRef.current !== callEpoch) return;

      const aiText =
        data.answer ||
        data.message ||
        `No matching details were found in the available ${companyName} records.`;

      setAskMessages((prev) =>
        attachAssistantReplyToQuestion(prev, messageId, {
          text: aiText,
          sources: data.sources || [],
          activities: data.activities || [],
        })
      );
    } catch (err) {
      if (isRequestAborted(err) || requestEpochRef.current !== callEpoch) {
        return;
      }
      const errMsg = getSafeAiErrorMessage(err);
      setAskMessages((prev) => markUserMessageFailed(prev, messageId, errMsg));
    } finally {
      if (requestEpochRef.current === callEpoch) {
        setRetryingMessageId(null);
      }
    }
  };

  const loadAnalysis = useCallback(async () => {
    if (!companyId || analysisInFlightRef.current) return;

    const callEpoch = requestEpochRef.current;
    analysisInFlightRef.current = true;
    setAnalysisError(null);
    setAnalysisLoading(true);

    try {
      const data = await executeRequest('analyse', (targetId, signal) =>
        executeIdempotentAnalysisGet({
          signal,
          maxRetries: 1,
          backoffMs: 600,
          requestFn: (reqSignal) =>
            api.get(`/api/ai/companies/${targetId}/analysis`, {
              signal: reqSignal,
              timeout: AI_REQUEST_TIMEOUTS.analysis,
            }),
        })
      );

      if (!data || requestEpochRef.current !== callEpoch) return;

      if (!data.success && data.status !== 'INSUFFICIENT_EVIDENCE' && data.status !== 'EMPTY_KNOWLEDGE_BASE') {
        setAnalysisError(data.message || 'Unable to analyse experiences.');
        return;
      }

      setAnalysisData(data);
    } catch (err) {
      if (isRequestAborted(err) || requestEpochRef.current !== callEpoch) {
        return;
      }
      setAnalysisError(getSafeAiErrorMessage(err));
    } finally {
      if (requestEpochRef.current === callEpoch) {
        analysisInFlightRef.current = false;
        setAnalysisLoading(false);
      }
    }
  }, [companyId, executeRequest]);

  const loadInsights = useCallback(async () => {
    if (!companyId || insightsInFlightRef.current) return;

    const callEpoch = requestEpochRef.current;
    insightsInFlightRef.current = true;
    setInsightsState((prev) => ({ ...prev, loading: true, error: null }));

    try {
      const data = await executeRequest('insights', (targetId, signal) =>
        api.post(
          `/api/ai/companies/${targetId}/insights`,
          {},
          { signal, timeout: AI_REQUEST_TIMEOUTS.insights }
        )
      );

      if (!data || requestEpochRef.current !== callEpoch) return;

      if (!data.success && data.status !== 'INSUFFICIENT_EVIDENCE') {
        setInsightsState({
          loading: false,
          error: data.message || 'Unable to generate AI preparation insights.',
          data: null,
        });
        return;
      }

      setInsightsState({
        loading: false,
        error: null,
        data,
      });
    } catch (err) {
      if (isRequestAborted(err) || requestEpochRef.current !== callEpoch) {
        return;
      }
      setInsightsState({
        loading: false,
        error: getSafeAiErrorMessage(err),
        data: null,
      });
    } finally {
      if (requestEpochRef.current === callEpoch) {
        insightsInFlightRef.current = false;
      }
    }
  }, [companyId, executeRequest]);

  const handleTabSelect = (tabId) => {
    setActiveTab(tabId);
    setSourceError(null);
    if (
      tabId === 'analyse' &&
      !analysisData &&
      !analysisInFlightRef.current &&
      !analysisError
    ) {
      loadAnalysis();
    }
  };

  const handleGeneratePlan = async (prefs) => {
    if (!companyId || planLoading) return;

    const callEpoch = requestEpochRef.current;
    setPlanError(null);
    setPlanLoading(true);

    try {
      const data = await executeRequest('plan', (targetId, signal) =>
        api.post(
          `/api/ai/companies/${targetId}/agent`,
          {
            mode: 'plan',
            preferences: {
              daysAvailable: Number(prefs.daysAvailable),
              hoursPerDay: Number(prefs.hoursPerDay),
              preferredLanguage:
                prefs.preferredLanguage === 'No preference' ? '' : prefs.preferredLanguage || '',
              weakTopics: prefs.weakTopics || [],
              strongTopics: prefs.strongTopics || [],
            },
          },
          { signal, timeout: AI_REQUEST_TIMEOUTS.plan }
        )
      );

      if (!data || requestEpochRef.current !== callEpoch) return;

      if (!data.success || !data.studyPlan) {
        setPlanError(data.message || 'Unable to generate study plan.');
        return;
      }

      setStudyPlanData(data);
    } catch (err) {
      if (isRequestAborted(err) || requestEpochRef.current !== callEpoch) {
        return;
      }
      setPlanError(getSafeAiErrorMessage(err));
    } finally {
      if (requestEpochRef.current === callEpoch) {
        setPlanLoading(false);
      }
    }
  };

  const handleOpenSource = async (source) => {
    if (!source?.experienceId || openingSourceId) return;

    setSourceError(null);
    setOpeningSourceId(source.sourceId);

    try {
      const outcome = await previewCitationPdf({ source });
      if (!outcome.ok) {
        setSourceError(outcome.message);
      }
    } finally {
      setOpeningSourceId(null);
    }
  };

  if (!company) return null;

  return (
    <section
      aria-label="PlaceVault AI Assistant"
      className="mt-8 rounded-2xl border border-vault-border bg-white shadow-sm"
    >
      {/* Header */}
      <div className="px-5 pt-5 sm:px-6 sm:pt-6">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-vault-surface text-[#6D28D9]">
            <svg className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z" />
            </svg>
          </span>
          <h2 className="text-lg font-bold tracking-tight text-slate-900 sm:text-xl">
            PlaceVault AI Assistant
          </h2>
        </div>

        {/* Horizontal Tabs — overflow-y-hidden prevents vertical scrollbar arrows */}
        <div
          role="tablist"
          aria-label="PlaceVault AI Assistant modes"
          className="mt-4 flex items-center gap-5 overflow-x-auto overflow-y-hidden border-b border-vault-border/80 sm:gap-8"
        >
          {TABS.map((tab) => {
            const isSelected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={isSelected}
                onClick={() => handleTabSelect(tab.id)}
                className={`inline-flex shrink-0 items-center gap-2 border-b-2 px-1 pb-3 pt-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-vault-primary ${
                  isSelected
                    ? 'border-vault-primary font-semibold text-[#6D28D9]'
                    : 'border-transparent font-medium text-slate-600 hover:text-slate-900'
                }`}
              >
                <TabIcon id={tab.id} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Active Mode Body */}
      <div className="p-5 sm:p-6">
        {sourceError && (
          <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs font-medium text-amber-900">
            {sourceError}
          </div>
        )}

        {activeTab === 'ask' && (
          <AskAiTab
            companyName={companyName}
            messages={askMessages}
            loading={askLoading}
            retryingMessageId={retryingMessageId}
            loadingStage={askLoadingStage}
            onSendQuestion={handleSendQuestion}
            onRetryQuestion={handleRetryQuestion}
            onOpenSource={handleOpenSource}
            openingSourceId={openingSourceId}
          />
        )}

        {activeTab === 'analyse' && (
          <ExperienceAnalysisTab
            companyName={companyName}
            analysis={analysisData}
            loading={analysisLoading}
            error={analysisError}
            onRefresh={() => {
              setInsightsState({ loading: false, error: null, data: null });
              loadAnalysis();
            }}
            insightsState={insightsState}
            onLoadInsights={loadInsights}
            onOpenSource={handleOpenSource}
            openingSourceId={openingSourceId}
          />
        )}

        {activeTab === 'plan' && (
          <StudyPlanTab
            companyName={companyName}
            preferences={preferences}
            onChangePreferences={setPreferences}
            studyPlanData={studyPlanData}
            loading={planLoading}
            error={planError}
            onGeneratePlan={handleGeneratePlan}
          />
        )}
      </div>
    </section>
  );
}
