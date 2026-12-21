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

export const AGENT_MODES = Object.freeze(['ask', 'analyse', 'plan']);

const MAX_MODEL_TURNS = 5;
const MAX_TOOL_EXECUTIONS = 8;
const DEFAULT_OVERALL_TIMEOUT_MS = 45000;
const DEFAULT_MODEL_TIMEOUT_MS = 20000;
const DEFAULT_TOOL_TIMEOUT_MS = 15000;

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

function classifyAgentGeminiError(err) {
  const status = err?.status || err?.statusCode || err?.cause?.status;
  const msg = String(err?.message || '').toLowerCase();
  const code = String(err?.code || err?.cause?.code || '').toUpperCase();

  if (status === 504 || err?.name === 'AbortError' || msg.includes('timeout') || msg.includes('aborted')) {
    return {
      status: 'AGENT_TIMEOUT',
      message: 'The AI assistant timed out while processing your request. Please try again.',
    };
  }
  if (status === 429 || msg.includes('resource_exhausted') || msg.includes('quota') || msg.includes('rate limit')) {
    return {
      status: 'QUOTA_EXCEEDED',
      message: 'AI quota or rate limit exceeded. Please try again shortly.',
    };
  }
  if (status === 401 || status === 403 || msg.includes('api key') || msg.includes('api_key_invalid')) {
    return {
      status: 'GEMINI_CONFIGURATION_ERROR',
      message: 'AI service configuration is invalid or unauthorized.',
    };
  }
  if (status === 404 || status === 503 || msg.includes('unavailable') || msg.includes('not found')) {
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
 * Strips/corrects nonexistent source references so hallucinated citations never reach the user.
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

  // Handle single or comma-separated source groups like [S1] or [S1, S2]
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
  const sources = [];
  const activities = [];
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
    topicStatistics: null,
    studyPlan: null,
    coverage,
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
    registerSource({ companyName, experienceId, pageNumber, chunkIndex, year, role }) {
      const dedupKey = `${experienceId}:${pageNumber}:${chunkIndex}`;
      if (sourceMap.has(dedupKey)) {
        return sourceMap.get(dedupKey);
      }
      const sourceId = `S${sources.length + 1}`;
      const entry = {
        sourceId,
        companyName,
        experienceId,
        pageNumber,
        year: year ?? null,
        role: role || '',
        label: buildSafeSourceLabel(companyName, year, pageNumber),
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
      return `Create a personalized ${days}-day preparation schedule with ${hours} hours per day based on the company data and my preferences.`;
    }
    return 'Help me create a personalized preparation plan for this company.';
  }
  return '';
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

  if (!companyId) {
    return buildErrorResponse({
      status: 'INVALID_COMPANY',
      message: 'A valid companyId is required.',
      mode,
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

  // Validate MongoDB ID unless a custom lookup dependency is injected for unit testing
  if (!deps.findCompanyById && !mongoose.Types.ObjectId.isValid(String(companyId))) {
    return buildErrorResponse({
      status: 'INVALID_COMPANY',
      message: 'Invalid company identifier.',
      mode,
    });
  }

  const company = deps.findCompanyById
    ? await deps.findCompanyById(companyId)
    : await Company.findById(companyId).select('_id name slug description website isActive rounds').lean();

  if (!company) {
    return buildErrorResponse({
      status: 'INVALID_COMPANY',
      message: 'Selected company was not found.',
      mode,
    });
  }

  if (company.isActive === false) {
    return buildErrorResponse({
      status: 'INACTIVE_COMPANY',
      message: 'Selected company is currently inactive.',
      mode,
      companyName: company.name,
    });
  }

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
          break;
        } catch (modelErr) {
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

        // Preserve exact model content parts, call IDs, ordering, and any thought signatures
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
              error: toolErr?.name === 'AbortError'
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

      // Enforce that analyse mode (and factual ask mode) gathers supporting tool evidence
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

    return {
      success: true,
      status: 'SUCCESS',
      mode,
      companyName: company.name,
      answer: sanitizedAnswer,
      sources: context.sources,
      activities: context.activities,
      topicStatistics: context.topicStatistics || [],
      studyPlan: context.studyPlan,
      coverage: context.coverage,
      meta: {
        modelCalls,
        toolExecutions,
        citedSourceIds,
        removedInvalidCitationsCount: removedInvalidCitations.length,
        processingTimeMs: Date.now() - startedAt,
      },
    };
  } catch (err) {
    console.error(
      'Placement agent error:',
      err?.status || err?.statusCode || err?.code || err?.name || 'UNKNOWN'
    );
    const classified = classifyAgentGeminiError(err);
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
        modelCalls,
        toolExecutions,
        processingTimeMs: Date.now() - startedAt,
      },
    });
  }
}
