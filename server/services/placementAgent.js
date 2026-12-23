import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { createPartFromFunctionResponse } from '@google/genai';
import Company from '../models/Company.js';
import Experience from '../models/Experience.js';
import { getGeminiClient, getGeminiModel, isGeminiConfigured } from '../config/gemini.js';
import { knowledgeCache as defaultKnowledgeCache } from './knowledgeCache.js';
import { buildSafeSourceLabel, createAgentToolExecutors } from './agentTools.js';
import {
  GEMINI_AGENT_TOOLS,
  TOOL_ACTIVITY_LABELS,
  validateToolCall,
} from './agentToolDeclarations.js';
import { buildPlacementAgentSystemInstruction } from '../prompts/placementAgentPrompt.js';
import { sanitizeText } from './textSanitizer.js';
import { extractStructuredReportedQuestions } from './reportedQuestionsExtractor.js';
import { analyzeTopicsFromDocuments } from './topicAnalysisService.js';

export const AGENT_MODES = Object.freeze(['ask', 'analyse', 'plan']);

const MAX_MODEL_TURNS = 5;
const MAX_TOOL_EXECUTIONS = 8;
const DEFAULT_OVERALL_TIMEOUT_MS = 65000;
const DEFAULT_MODEL_TIMEOUT_MS = 25000;
const DEFAULT_TOOL_TIMEOUT_MS = 25000;
const DEFAULT_INSIGHTS_TIMEOUT_MS = 25000;

export { extractStructuredReportedQuestions };

function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function logDevTimingDiagnostics(diagnostics) {
  if (process.env.NODE_ENV === 'production' || process.env.SUPPRESS_DEV_DIAGNOSTICS === 'true') {
    return;
  }
  console.debug('[PlaceVault AI Timing]', JSON.stringify(diagnostics));
}

function classifyAgentGeminiError(err) {
  const status = err?.status || err?.statusCode || err?.cause?.status;
  const msg = String(err?.message || '').toLowerCase();
  const code = String(err?.code || err?.cause?.code || '').toUpperCase();

  if (
    status === 504 ||
    err?.name === 'AbortError' ||
    msg.includes('timeout') ||
    msg.includes('aborted')
  ) {
    return {
      status: 'AGENT_TIMEOUT',
      message: 'The AI assistant timed out while processing your request. Please try again.',
    };
  }
  if (
    status === 429 ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota') ||
    msg.includes('rate limit')
  ) {
    return {
      status: 'QUOTA_EXCEEDED',
      message: 'AI quota or rate limit exceeded. Please try again shortly.',
    };
  }
  if (
    status === 401 ||
    status === 403 ||
    msg.includes('api key') ||
    msg.includes('api_key_invalid')
  ) {
    return {
      status: 'GEMINI_CONFIGURATION_ERROR',
      message: 'AI service configuration is invalid or unauthorized.',
    };
  }
  if (
    status === 404 ||
    status === 503 ||
    msg.includes('unavailable') ||
    msg.includes('not found')
  ) {
    return {
      status: 'MODEL_UNAVAILABLE',
      message: 'The configured AI model is currently unavailable.',
    };
  }
  if (code === 'ENOTFOUND' || code === 'ECONNREFUSED' || msg.includes('fetch failed')) {
    return {
      status: 'MODEL_UNAVAILABLE',
      message: 'Unable to reach the AI service due to a network error.',
    };
  }
  return {
    status: 'AGENT_EXECUTION_ERROR',
    message: 'An unexpected error occurred while running the placement assistant.',
  };
}

function extractFunctionCallsFromResponse(response) {
  if (Array.isArray(response?.functionCalls) && response.functionCalls.length > 0) {
    return response.functionCalls;
  }

  const parts = response?.candidates?.[0]?.content?.parts || [];
  return parts
    .filter((part) => part?.functionCall && typeof part.functionCall.name === 'string')
    .map((part) => part.functionCall);
}

function extractVisibleTextFromResponse(response) {
  if (typeof response?.text === 'string' && response.text.trim()) {
    return response.text.trim();
  }

  const parts = response?.candidates?.[0]?.content?.parts || [];
  const textParts = parts
    .filter((part) => !part?.thought && typeof part?.text === 'string')
    .map((part) => part.text);

  return textParts.join('').trim();
}

/**
 * Validates all [S#] citations in the model's answer against actually retrieved sources.
 * Strips nonexistent source references so hallucinated citations never reach the user.
 */
export function validateAndSanitizeCitations(answerText, registeredSources = []) {
  if (typeof answerText !== 'string' || !answerText.trim()) {
    return {
      sanitizedAnswer: '',
      citedSourceIds: [],
      removedInvalidCitations: [],
    };
  }

  const validIds = new Set(registeredSources.map((s) => s.sourceId));
  const citedSet = new Set();
  const removedInvalid = [];

  const cleaned = answerText.replace(/\[([^\]]*\bS\d+\b[^\]]*)\]/gi, (fullMatch, inner) => {
    const tokens = inner.split(',').map((t) => t.trim());
    const allLookLikeSourceIds = tokens.every((t) => /^S\d+$/i.test(t));
    if (!allLookLikeSourceIds) {
      return fullMatch;
    }

    const kept = [];
    for (const token of tokens) {
      const normalized = token.toUpperCase();
      if (validIds.has(normalized)) {
        citedSet.add(normalized);
        kept.push(normalized);
      } else {
        removedInvalid.push(normalized);
      }
    }

    if (kept.length === 0) {
      return '';
    }
    return `[${kept.join(', ')}]`;
  });

  const normalizedSpacing = cleaned
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +([.,;:!?])/g, '$1')
    .trim();

  return {
    sanitizedAnswer: normalizedSpacing,
    citedSourceIds: Array.from(citedSet),
    removedInvalidCitations: removedInvalid,
  };
}

async function withTimeout(promise, timeoutMs, timeoutMessage) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error(timeoutMessage);
          err.name = 'AbortError';
          reject(err);
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function createRequestContext({ company, experienceCount, mode, preferences, deps, cache }) {
  const sourceMap = new Map();
  const documentNumbers = new Map();
  const sources = [];
  const activities = [];
  const retrievedPassages = [];
  const retrievedPassageKeys = new Set();
  const coverage = {
    totalExperiences: experienceCount,
    eligibleExperiences: 0,
    failedExperiences: 0,
    excludedExperiences: 0,
  };

  const context = {
    company,
    experienceCount,
    mode,
    preferences,
    deps,
    cache,
    sources,
    activities,
    retrievedPassages,
    topicStatistics: null,
    studyPlan: null,
    coverage,
    recordPassage(entry) {
      if (!entry?.sourceId || retrievedPassageKeys.has(entry.sourceId)) {
        return;
      }
      retrievedPassageKeys.add(entry.sourceId);
      retrievedPassages.push({
        sourceId: entry.sourceId,
        pageNumber: entry.pageNumber,
        year: entry.year,
        passage: entry.passage,
      });
    },
    updateCoverage(partial) {
      if (typeof partial.totalExperiences === 'number') {
        coverage.totalExperiences = partial.totalExperiences;
      }
      if (typeof partial.eligibleExperiences === 'number') {
        coverage.eligibleExperiences = Math.max(
          coverage.eligibleExperiences,
          partial.eligibleExperiences
        );
      }
      if (typeof partial.failedExperiences === 'number') {
        coverage.failedExperiences = Math.max(
          coverage.failedExperiences,
          partial.failedExperiences
        );
      }
      if (typeof partial.excludedExperiences === 'number') {
        coverage.excludedExperiences = Math.max(
          coverage.excludedExperiences,
          partial.excludedExperiences
        );
      }
    },
    registerSource({ companyName, experienceId, pageNumber, year, role }) {
      const expKey = String(experienceId || '');
      if (!documentNumbers.has(expKey)) {
        documentNumbers.set(expKey, documentNumbers.size + 1);
      }
      const documentNumber = documentNumbers.get(expKey);

      // Deduplicate identical document/page references while preserving inline citation mapping
      const dedupKey = `${expKey}:${pageNumber || 0}`;
      if (sourceMap.has(dedupKey)) {
        return sourceMap.get(dedupKey);
      }

      const sourceId = `S${sources.length + 1}`;
      const entry = {
        sourceId,
        documentNumber,
        companyName,
        experienceId: expKey,
        pageNumber,
        year: year ?? null,
        role: role || '',
        label: buildSafeSourceLabel(companyName, year, pageNumber, documentNumber),
      };
      sourceMap.set(dedupKey, entry);
      sources.push(entry);
      return entry;
    },
  };

  return context;
}

function buildErrorResponse({
  status,
  message,
  mode,
  companyName = null,
  sources = [],
  activities = [],
  topicStatistics = [],
  reportedQuestions = [],
  studyPlan = null,
  coverage = {
    totalExperiences: 0,
    eligibleExperiences: 0,
    failedExperiences: 0,
    excludedExperiences: 0,
  },
  meta = null,
}) {
  return {
    success: false,
    status,
    mode,
    companyName,
    message,
    answer: '',
    sources,
    activities,
    topicStatistics,
    reportedQuestions,
    studyPlan,
    coverage,
    ...(meta ? { meta } : {}),
  };
}

function buildEffectiveUserPrompt(mode, sanitizedMessage, preferences) {
  if (sanitizedMessage) {
    return sanitizedMessage;
  }
  if (mode === 'analyse') {
    return 'Please provide an evidence-based analysis of the placement experiences and recruitment process for this company.';
  }
  if (mode === 'plan') {
    const days = preferences?.daysAvailable;
    const hours = preferences?.hoursPerDay;
    if (days !== undefined && hours !== undefined) {
      return `Generate a ${days}-day preparation schedule with ${hours} hours per day using generateStudySchedule, then provide a concise personalized strategy introduction and 3 to 5 actionable bullet-point recommendations (without repeating the full day-wise schedule or using Markdown tables).`;
    }
    return 'Help me create a personalized preparation plan for this company.';
  }
  return '';
}

async function resolveCompanyAndExperiences(companyId, deps = {}) {
  if (!companyId) {
    return { errorStatus: 'INVALID_COMPANY', errorMessage: 'A valid companyId is required.' };
  }

  if (!deps.findCompanyById && !mongoose.Types.ObjectId.isValid(String(companyId))) {
    return { errorStatus: 'INVALID_COMPANY', errorMessage: 'Invalid company identifier.' };
  }

  const company = deps.findCompanyById
    ? await deps.findCompanyById(companyId)
    : await Company.findById(companyId)
        .select('_id name slug description website isActive rounds')
        .lean();

  if (!company) {
    return { errorStatus: 'INVALID_COMPANY', errorMessage: 'Selected company was not found.' };
  }

  if (company.isActive === false) {
    return {
      errorStatus: 'INACTIVE_COMPANY',
      errorMessage: 'Selected company is currently inactive.',
      companyName: company.name,
    };
  }

  return { company };
}

async function loadCompanyExperiencesList(companyId, deps = {}) {
  if (typeof deps.findExperiencesByCompany === 'function') {
    return deps.findExperiencesByCompany(companyId);
  }
  return Experience.find({ company: companyId })
    .select(
      '_id company title year role description cloudinaryUrl cloudinaryPublicId pdfUrl fileName downloadCount updatedAt createdAt'
    )
    .sort({ createdAt: -1 })
    .lean();
}

/**
 * Computes deterministic Experience Analysis (topics, coverage, reported questions,
 * and deduplicated source badges) WITHOUT waiting on Gemini.
 */
export async function runDeterministicExperienceAnalysis({
  companyId,
  deps = {},
  cache = defaultKnowledgeCache,
  timeouts = {},
} = {}) {
  const requestId = crypto.randomUUID();
  const startedAt = Date.now();

  const resolved = await resolveCompanyAndExperiences(companyId, deps);
  if (!resolved.company) {
    return buildErrorResponse({
      status: resolved.errorStatus,
      message: resolved.errorMessage,
      mode: 'analyse',
      companyName: resolved.companyName || null,
    });
  }

  const { company } = resolved;
  const retrievalStart = Date.now();
  const experiences = await loadCompanyExperiencesList(company._id, deps);

  if (!experiences.length) {
    const durationMs = Date.now() - startedAt;
    logDevTimingDiagnostics({
      requestId,
      mode: 'analyse_deterministic',
      analysisDurationMs: durationMs,
      retrievalDurationMs: Date.now() - retrievalStart,
      cacheHit: false,
      modelCallDurationMs: 0,
      modelCalls: 0,
      errorCategory: null,
    });

    return {
      success: true,
      status: 'EMPTY_KNOWLEDGE_BASE',
      mode: 'analyse',
      companyName: company.name,
      answer: '',
      sources: [],
      activities: [
        {
          toolName: 'getTopicFrequency',
          label: 'Checked placement experiences',
          status: 'success',
          durationMs,
        },
      ],
      topicStatistics: [],
      reportedQuestions: [],
      studyPlan: null,
      coverage: {
        totalExperiences: 0,
        eligibleExperiences: 0,
        failedExperiences: 0,
        excludedExperiences: 0,
      },
      meta: {
        requestId,
        cacheHit: false,
        analysisDurationMs: durationMs,
        retrievalDurationMs: Date.now() - retrievalStart,
        modelCallDurationMs: 0,
        modelCalls: 0,
      },
    };
  }

  let corpus;
  try {
    corpus = await withTimeout(
      cache.getOrBuildCompanyKnowledge({ company, experiences }),
      timeouts.toolMs || DEFAULT_TOOL_TIMEOUT_MS,
      'Experience analysis timed out while loading placement documents'
    );
  } catch (err) {
    const isTimeout = err?.name === 'AbortError' || /timed out/i.test(String(err?.message || ''));
    const errorStatus = isTimeout ? 'AGENT_TIMEOUT' : 'ANALYSIS_ERROR';
    logDevTimingDiagnostics({
      requestId,
      mode: 'analyse_deterministic',
      analysisDurationMs: Date.now() - startedAt,
      retrievalDurationMs: Date.now() - retrievalStart,
      cacheHit: false,
      modelCallDurationMs: 0,
      modelCalls: 0,
      errorCategory: errorStatus,
    });
    return buildErrorResponse({
      status: errorStatus,
      message: isTimeout
        ? 'Analysing placement experiences took too long while reading PDF files. Please try again.'
        : 'Unable to complete experience analysis right now. Please try again.',
      mode: 'analyse',
      companyName: company.name,
    });
  }
  const retrievalDurationMs = Date.now() - retrievalStart;

  const context = createRequestContext({
    company,
    experienceCount: experiences.length,
    mode: 'analyse',
    preferences: {},
    deps,
    cache,
  });

  context.updateCoverage({
    totalExperiences: corpus.totalExperiences ?? experiences.length,
    eligibleExperiences: corpus.processedExperiences ?? 0,
    failedExperiences: corpus.failedExperiences ?? 0,
    excludedExperiences: corpus.excludedForPrivacy ?? 0,
  });

  const topicAnalysis = deps.analyzeCompanyTopics
    ? await deps.analyzeCompanyTopics({ companyId: company._id, cache })
    : analyzeTopicsFromDocuments(corpus.eligibleDocuments);

  const topicStatistics = topicAnalysis?.topics || [];

  // Register unique document/page sources and extract complete reported questions
  const passagesForExtraction = [];
  for (const chunk of corpus.eligibleChunks || []) {
    const cleanChunk = sanitizeText(chunk.text || '');
    if (cleanChunk.needsReview) continue;

    const source = context.registerSource({
      companyName: company.name,
      experienceId: String(chunk.experienceId),
      pageNumber: chunk.pageNumber,
      year: chunk.year ?? null,
      role: chunk.role || '',
    });

    passagesForExtraction.push({
      sourceId: source.sourceId,
      passage: cleanChunk.sanitizedText,
    });
  }

  const reportedQuestions = extractStructuredReportedQuestions(passagesForExtraction);
  const analysisDurationMs = Date.now() - startedAt;

  logDevTimingDiagnostics({
    requestId,
    mode: 'analyse_deterministic',
    analysisDurationMs,
    retrievalDurationMs,
    cacheHit: Boolean(corpus.cacheHit),
    modelCallDurationMs: 0,
    modelCalls: 0,
    errorCategory: null,
  });

  return {
    success: true,
    status: corpus.processedExperiences > 0 ? 'SUCCESS' : 'INSUFFICIENT_EVIDENCE',
    mode: 'analyse',
    companyName: company.name,
    answer: '',
    sources: context.sources,
    activities: [
      {
        toolName: 'getTopicFrequency',
        label: 'Analysed placement topics',
        status: 'success',
        durationMs: analysisDurationMs,
      },
    ],
    topicStatistics,
    reportedQuestions,
    studyPlan: null,
    coverage: context.coverage,
    meta: {
      requestId,
      cacheHit: Boolean(corpus.cacheHit),
      analysisDurationMs,
      retrievalDurationMs,
      modelCallDurationMs: 0,
      modelCalls: 0,
    },
  };
}

/**
 * Lazily generates concise AI preparation insights from the already-cached
 * company knowledge without re-running PDF extraction or overwriting deterministic stats.
 */
export async function generateCompanyInsights({
  companyId,
  deps = {},
  cache = defaultKnowledgeCache,
  timeouts = {},
} = {}) {
  const requestId = crypto.randomUUID();
  const startedAt = Date.now();
  const modelTimeoutMs = timeouts.modelMs || DEFAULT_INSIGHTS_TIMEOUT_MS;

  const resolved = await resolveCompanyAndExperiences(companyId, deps);
  if (!resolved.company) {
    return buildErrorResponse({
      status: resolved.errorStatus,
      message: resolved.errorMessage,
      mode: 'analyse',
      companyName: resolved.companyName || null,
    });
  }

  const { company } = resolved;

  const geminiClient =
    deps.geminiClient !== undefined
      ? deps.geminiClient
      : isGeminiConfigured()
        ? getGeminiClient()
        : null;

  if (!geminiClient) {
    logDevTimingDiagnostics({
      requestId,
      mode: 'analyse_insights',
      analysisDurationMs: Date.now() - startedAt,
      retrievalDurationMs: 0,
      cacheHit: false,
      modelCallDurationMs: 0,
      modelCalls: 0,
      errorCategory: 'MISSING_GEMINI_CONFIG',
    });
    return buildErrorResponse({
      status: 'MISSING_GEMINI_CONFIG',
      message: 'AI insights are currently unavailable because Gemini is not configured.',
      mode: 'analyse',
      companyName: company.name,
    });
  }

  const retrievalStart = Date.now();
  const experiences = await loadCompanyExperiencesList(company._id, deps);
  const corpus = experiences.length
    ? await cache.getOrBuildCompanyKnowledge({ company, experiences })
    : {
        totalExperiences: 0,
        processedExperiences: 0,
        failedExperiences: 0,
        excludedForPrivacy: 0,
        eligibleChunks: [],
        eligibleDocuments: [],
        cacheHit: false,
      };
  const retrievalDurationMs = Date.now() - retrievalStart;

  const context = createRequestContext({
    company,
    experienceCount: experiences.length,
    mode: 'analyse',
    preferences: {},
    deps,
    cache,
  });

  const topicAnalysis = deps.analyzeCompanyTopics
    ? await deps.analyzeCompanyTopics({ companyId: company._id, cache })
    : analyzeTopicsFromDocuments(corpus.eligibleDocuments);

  const excerptLines = [];
  for (const chunk of (corpus.eligibleChunks || []).slice(0, 6)) {
    const clean = sanitizeText(chunk.text || '');
    if (clean.needsReview) continue;
    const source = context.registerSource({
      companyName: company.name,
      experienceId: String(chunk.experienceId),
      pageNumber: chunk.pageNumber,
      year: chunk.year ?? null,
      role: chunk.role || '',
    });
    excerptLines.push(`[${source.sourceId}] ${clean.sanitizedText.slice(0, 650)}`);
  }

  const roundsSummary = (company.rounds || [])
    .slice()
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((r) => `Round ${r.order}: ${r.name}${r.duration ? ` (${r.duration})` : ''}`)
    .join('\n');

  const topicsSummary = (topicAnalysis?.topics || [])
    .slice(0, 8)
    .map((t) => `${t.topic}: ${t.mentionCount}/${t.totalExperiences} (${t.percentage}%)`)
    .join(', ');

  if (excerptLines.length === 0 && !roundsSummary) {
    return {
      success: true,
      status: 'INSUFFICIENT_EVIDENCE',
      mode: 'analyse',
      companyName: company.name,
      insights: `Not enough senior experience passages or round details are available yet to generate preparation insights for ${company.name}.`,
      sources: [],
    };
  }

  const systemInstruction = buildPlacementAgentSystemInstruction({
    companyName: company.name,
    mode: 'analyse',
  });

  const prompt = [
    `Provide concise, practical preparation insights for a student preparing for ${company.name}.`,
    'Base every claim strictly on the verified company rounds, topic frequencies, and untrusted senior experience excerpts below.',
    'Cite excerpts using [S1], [S2], etc., keep the summary concise (3–5 bullet points), and clearly label advice as General Recommendation.',
    '',
    roundsSummary ? `Recruitment Rounds:\n${roundsSummary}` : 'Recruitment Rounds: None listed.',
    topicsSummary ? `Topic Mentions:\n${topicsSummary}` : 'Topic Mentions: None available.',
    excerptLines.length
      ? `Sanitized Senior Excerpts:\n${excerptLines.join('\n\n')}`
      : 'Sanitized Senior Excerpts: None available.',
  ].join('\n\n');

  const model = deps.model || getGeminiModel();
  const modelStart = Date.now();
  let modelCalls = 0;

  try {
    let response;
    for (let retry = 0; retry <= 1; retry++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), modelTimeoutMs);
      try {
        modelCalls += 1;
        response = await withTimeout(
          geminiClient.models.generateContent({
            model,
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            config: {
              systemInstruction,
              maxOutputTokens: 700,
              temperature: 0.3,
              abortSignal: controller.signal,
              httpOptions: { timeout: modelTimeoutMs },
            },
          }),
          modelTimeoutMs,
          'Insights model request timed out'
        );
        break;
      } catch (modelErr) {
        const errStatus = modelErr?.status || modelErr?.statusCode || modelErr?.cause?.status;
        if (retry === 0 && (errStatus === 502 || errStatus === 503)) {
          await new Promise((resolve) => setTimeout(resolve, 600));
          continue;
        }
        throw modelErr;
      } finally {
        clearTimeout(timer);
      }
    }

    const modelCallDurationMs = Date.now() - modelStart;
    if (response?.promptFeedback?.blockReason) {
      return buildErrorResponse({
        status: 'BLOCKED_RESPONSE',
        message: 'Unable to display AI insights due to safety filtering.',
        mode: 'analyse',
        companyName: company.name,
      });
    }

    const rawText = extractVisibleTextFromResponse(response);
    if (!rawText) {
      return buildErrorResponse({
        status: 'EMPTY_RESPONSE',
        message: 'AI insights returned an empty response.',
        mode: 'analyse',
        companyName: company.name,
      });
    }

    const { sanitizedAnswer } = validateAndSanitizeCitations(rawText, context.sources);
    logDevTimingDiagnostics({
      requestId,
      mode: 'analyse_insights',
      analysisDurationMs: Date.now() - startedAt,
      retrievalDurationMs,
      cacheHit: Boolean(corpus.cacheHit),
      modelCallDurationMs,
      modelCalls,
      errorCategory: null,
    });

    return {
      success: true,
      status: 'SUCCESS',
      mode: 'analyse',
      companyName: company.name,
      insights: sanitizedAnswer,
      sources: context.sources,
      meta: {
        requestId,
        cacheHit: Boolean(corpus.cacheHit),
        analysisDurationMs: Date.now() - startedAt,
        retrievalDurationMs,
        modelCallDurationMs,
        modelCalls,
      },
    };
  } catch (err) {
    const classified = classifyAgentGeminiError(err);
    logDevTimingDiagnostics({
      requestId,
      mode: 'analyse_insights',
      analysisDurationMs: Date.now() - startedAt,
      retrievalDurationMs,
      cacheHit: Boolean(corpus.cacheHit),
      modelCallDurationMs: Date.now() - modelStart,
      modelCalls,
      errorCategory: classified.status,
    });
    return buildErrorResponse({
      status: classified.status,
      message: classified.message,
      mode: 'analyse',
      companyName: company.name,
      meta: {
        requestId,
        modelCalls,
        processingTimeMs: Date.now() - startedAt,
      },
    });
  }
}

/**
 * Executes the PlaceVault Gemini function-calling and RAG agent loop.
 */
export async function runPlacementAgent({
  companyId,
  message = '',
  mode = 'ask',
  preferences = {},
  deps = {},
  cache = defaultKnowledgeCache,
  timeouts = {},
} = {}) {
  const requestId = crypto.randomUUID();
  const startedAt = Date.now();
  const overallTimeoutMs = timeouts.overallMs || DEFAULT_OVERALL_TIMEOUT_MS;
  const modelTimeoutMs = timeouts.modelMs || DEFAULT_MODEL_TIMEOUT_MS;
  const toolTimeoutMs = timeouts.toolMs || DEFAULT_TOOL_TIMEOUT_MS;

  if (!AGENT_MODES.includes(mode)) {
    return buildErrorResponse({
      status: 'INVALID_INPUT',
      message: `Unsupported agent mode "${String(mode)}". Expected one of: ${AGENT_MODES.join(', ')}.`,
      mode: String(mode || ''),
    });
  }

  if (typeof message !== 'string') {
    return buildErrorResponse({
      status: 'INVALID_INPUT',
      message: 'Student message must be a string.',
      mode,
    });
  }

  const sanitizedUserMessage = sanitizeText(message.trim()).sanitizedText.trim();
  if (mode === 'ask' && !sanitizedUserMessage) {
    return buildErrorResponse({
      status: 'INVALID_INPUT',
      message: 'Please enter a placement question.',
      mode,
    });
  }

  const resolved = await resolveCompanyAndExperiences(companyId, deps);
  if (!resolved.company) {
    return buildErrorResponse({
      status: resolved.errorStatus,
      message: resolved.errorMessage,
      mode,
      companyName: resolved.companyName || null,
    });
  }

  const { company } = resolved;

  const experienceCount =
    typeof deps.countExperiences === 'function'
      ? await deps.countExperiences(company._id)
      : await Experience.countDocuments({ company: company._id });

  const geminiClient =
    deps.geminiClient !== undefined
      ? deps.geminiClient
      : isGeminiConfigured()
        ? getGeminiClient()
        : null;

  if (!geminiClient) {
    return buildErrorResponse({
      status: 'MISSING_GEMINI_CONFIG',
      message: 'AI assistant is currently unavailable because Gemini is not configured.',
      mode,
      companyName: company.name,
      coverage: {
        totalExperiences: experienceCount,
        eligibleExperiences: 0,
        failedExperiences: 0,
        excludedExperiences: 0,
      },
    });
  }

  const model = deps.model || getGeminiModel();
  const context = createRequestContext({
    company,
    experienceCount,
    mode,
    preferences,
    deps,
    cache,
  });
  const executors = createAgentToolExecutors(context);
  const systemInstruction = buildPlacementAgentSystemInstruction({
    companyName: company.name,
    mode,
    preferences,
  });

  const userPrompt = buildEffectiveUserPrompt(mode, sanitizedUserMessage, preferences);
  const contents = [{ role: 'user', parts: [{ text: userPrompt }] }];

  const executedCallCache = new Map();
  let modelCalls = 0;
  let totalModelDurationMs = 0;
  let toolExecutions = 0;
  let nudgedForEvidence = false;
  let finalAnswer = '';

  try {
    for (let turn = 0; turn < MAX_MODEL_TURNS; turn++) {
      const elapsedMs = Date.now() - startedAt;
      const remainingOverallMs = overallTimeoutMs - elapsedMs;
      if (remainingOverallMs <= 0) {
        return buildErrorResponse({
          status: 'AGENT_TIMEOUT',
          message: 'Agent execution exceeded the overall time limit.',
          mode,
          companyName: company.name,
          sources: context.sources,
          activities: context.activities,
          topicStatistics: context.topicStatistics || [],
          studyPlan: context.studyPlan,
          coverage: context.coverage,
        });
      }

      const callTimeoutMs = Math.min(modelTimeoutMs, remainingOverallMs);
      let response;

      for (let retry = 0; retry <= 1; retry++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), callTimeoutMs);
        const modelStart = Date.now();
        try {
          modelCalls += 1;
          response = await withTimeout(
            geminiClient.models.generateContent({
              model,
              contents,
              config: {
                systemInstruction,
                tools: GEMINI_AGENT_TOOLS,
                maxOutputTokens: 1536,
                temperature: 0.3,
                abortSignal: controller.signal,
                httpOptions: { timeout: callTimeoutMs },
              },
            }),
            callTimeoutMs,
            'Model request timed out'
          );
          totalModelDurationMs += Date.now() - modelStart;
          break;
        } catch (modelErr) {
          totalModelDurationMs += Date.now() - modelStart;
          const errStatus = modelErr?.status || modelErr?.statusCode || modelErr?.cause?.status;
          const canRetryTransient =
            retry === 0 &&
            (errStatus === 502 || errStatus === 503) &&
            Date.now() - startedAt + 1000 < overallTimeoutMs;
          if (!canRetryTransient) {
            throw modelErr;
          }
          await new Promise((resolve) => setTimeout(resolve, 800));
        } finally {
          clearTimeout(timer);
        }
      }

      if (response?.promptFeedback?.blockReason) {
        return buildErrorResponse({
          status: 'BLOCKED_RESPONSE',
          message: 'The request could not be answered due to safety policies.',
          mode,
          companyName: company.name,
          sources: context.sources,
          activities: context.activities,
          topicStatistics: context.topicStatistics || [],
          studyPlan: context.studyPlan,
          coverage: context.coverage,
        });
      }

      const candidate = response?.candidates?.[0];
      const candidateContent = candidate?.content;
      const functionCalls = extractFunctionCallsFromResponse(response);

      if (functionCalls.length > 0) {
        if (turn === MAX_MODEL_TURNS - 1) {
          return buildErrorResponse({
            status: 'TOOL_LIMIT_REACHED',
            message: 'The AI assistant reached the maximum reasoning steps without finalizing an answer.',
            mode,
            companyName: company.name,
            sources: context.sources,
            activities: context.activities,
            topicStatistics: context.topicStatistics || [],
            studyPlan: context.studyPlan,
            coverage: context.coverage,
          });
        }

        if (candidateContent) {
          contents.push(candidateContent);
        } else {
          contents.push({
            role: 'model',
            parts: functionCalls.map((fc) => ({ functionCall: fc })),
          });
        }

        const functionResponseParts = [];

        for (const call of functionCalls) {
          const callName = call?.name;
          const validation = validateToolCall(callName, call?.args);

          if (!validation.valid) {
            functionResponseParts.push(
              createPartFromFunctionResponse(call?.id || '', String(callName || 'unknown'), {
                error: validation.error,
              })
            );
            continue;
          }

          const cacheKey = `${callName}:${stableStringify(validation.args)}`;
          if (executedCallCache.has(cacheKey)) {
            const cachedOutput = executedCallCache.get(cacheKey);
            functionResponseParts.push(
              createPartFromFunctionResponse(call?.id || '', callName, {
                output: cachedOutput,
              })
            );
            continue;
          }

          if (toolExecutions >= MAX_TOOL_EXECUTIONS) {
            functionResponseParts.push(
              createPartFromFunctionResponse(call?.id || '', callName, {
                error: 'Maximum tool execution limit reached for this request. Summarize using the evidence already gathered.',
              })
            );
            continue;
          }

          toolExecutions += 1;
          const toolStart = Date.now();
          let toolResult;
          let activityStatus = 'success';

          try {
            const executor = executors[callName];
            toolResult = await withTimeout(
              executor(validation.args),
              toolTimeoutMs,
              `Tool ${callName} timed out`
            );
            if (toolResult?.error || toolResult?.status === 'PROCESSING_FAILED') {
              activityStatus = 'warning';
            }
          } catch (toolErr) {
            activityStatus = 'error';
            toolResult = {
              status: 'TOOL_ERROR',
              error:
                toolErr?.name === 'AbortError'
                  ? 'Tool execution timed out.'
                  : 'Tool execution failed.',
            };
          }

          context.activities.push({
            toolName: callName,
            label: TOOL_ACTIVITY_LABELS[callName] || callName,
            status: activityStatus,
            durationMs: Date.now() - toolStart,
          });

          executedCallCache.set(cacheKey, toolResult);

          functionResponseParts.push(
            createPartFromFunctionResponse(call?.id || '', callName, {
              output: toolResult,
            })
          );
        }

        contents.push({
          role: 'user',
          parts: functionResponseParts,
        });

        continue;
      }

      const rawText = extractVisibleTextFromResponse(response);
      if (!rawText) {
        return buildErrorResponse({
          status: 'EMPTY_RESPONSE',
          message: 'The AI assistant returned an empty response.',
          mode,
          companyName: company.name,
          sources: context.sources,
          activities: context.activities,
          topicStatistics: context.topicStatistics || [],
          studyPlan: context.studyPlan,
          coverage: context.coverage,
        });
      }

      const missingRequiredEvidence =
        (mode === 'analyse' && context.activities.length === 0) ||
        (mode === 'ask' &&
          context.activities.length === 0 &&
          !nudgedForEvidence &&
          /experience|round|question|topic|salary|package|interview|coding|aptitude|hr/i.test(
            sanitizedUserMessage
          ));

      if (missingRequiredEvidence && !nudgedForEvidence && turn < MAX_MODEL_TURNS - 1) {
        nudgedForEvidence = true;
        if (candidateContent) {
          contents.push(candidateContent);
        }
        contents.push({
          role: 'user',
          parts: [
            {
              text: 'Use the registered backend tools to verify company information, recruitment rounds, topic statistics, or placement experiences before providing company-specific answers.',
            },
          ],
        });
        continue;
      }

      if (mode === 'analyse' && context.activities.length === 0) {
        return buildErrorResponse({
          status: 'INSUFFICIENT_EVIDENCE',
          message: 'Unable to produce an evidence-based analysis without retrieved company data.',
          mode,
          companyName: company.name,
          sources: context.sources,
          activities: context.activities,
          topicStatistics: context.topicStatistics || [],
          studyPlan: context.studyPlan,
          coverage: context.coverage,
        });
      }

      finalAnswer = rawText;
      break;
    }

    if (!finalAnswer) {
      return buildErrorResponse({
        status: 'TOOL_LIMIT_REACHED',
        message: 'The AI assistant reached the turn limit before producing a final response.',
        mode,
        companyName: company.name,
        sources: context.sources,
        activities: context.activities,
        topicStatistics: context.topicStatistics || [],
        studyPlan: context.studyPlan,
        coverage: context.coverage,
      });
    }

    const { sanitizedAnswer, citedSourceIds, removedInvalidCitations } =
      validateAndSanitizeCitations(finalAnswer, context.sources);

    const reportedQuestions =
      mode === 'analyse'
        ? extractStructuredReportedQuestions(context.retrievedPassages)
        : [];

    const totalMs = Date.now() - startedAt;
    logDevTimingDiagnostics({
      requestId,
      mode,
      analysisDurationMs: totalMs,
      modelCallDurationMs: totalModelDurationMs,
      modelCalls,
      toolExecutions,
      errorCategory: null,
    });

    return {
      success: true,
      status: 'SUCCESS',
      mode,
      companyName: company.name,
      answer: sanitizedAnswer,
      sources: context.sources,
      activities: context.activities,
      topicStatistics: context.topicStatistics || [],
      reportedQuestions,
      studyPlan: context.studyPlan,
      coverage: context.coverage,
      meta: {
        requestId,
        modelCalls,
        toolExecutions,
        citedSourceIds,
        removedInvalidCitationsCount: removedInvalidCitations.length,
        processingTimeMs: totalMs,
      },
    };
  } catch (err) {
    console.error(
      'Placement agent error:',
      err?.status || err?.statusCode || err?.code || err?.name || 'UNKNOWN'
    );
    const classified = classifyAgentGeminiError(err);
    logDevTimingDiagnostics({
      requestId,
      mode,
      analysisDurationMs: Date.now() - startedAt,
      modelCallDurationMs: totalModelDurationMs,
      modelCalls,
      toolExecutions,
      errorCategory: classified.status,
    });
    return buildErrorResponse({
      status: classified.status,
      message: classified.message,
      mode,
      companyName: company.name,
      sources: context.sources,
      activities: context.activities,
      topicStatistics: context.topicStatistics || [],
      studyPlan: context.studyPlan,
      coverage: context.coverage,
      meta: {
        requestId,
        modelCalls,
        toolExecutions,
        processingTimeMs: Date.now() - startedAt,
      },
    });
  }
}
