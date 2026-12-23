import mongoose from 'mongoose';
import rateLimit from 'express-rate-limit';
import {
  AGENT_MODES,
  generateCompanyInsights,
  runDeterministicExperienceAnalysis,
  runPlacementAgent,
} from '../services/placementAgent.js';
import { StudyPlannerError, validateScheduleInputs } from '../services/studyPlanner.js';

const MAX_MESSAGE_LENGTH = 1000;
const MAX_BODY_BYTES = 16 * 1024;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const DEFAULT_RATE_LIMIT_MAX = 10;

export function createUserAiRateLimiter({
  windowMs = DEFAULT_RATE_LIMIT_WINDOW_MS,
  max = Number(process.env.AI_RATE_LIMIT_MAX || DEFAULT_RATE_LIMIT_MAX),
} = {}) {
  const safeMax = Number.isFinite(max) && max > 0 ? Math.floor(max) : DEFAULT_RATE_LIMIT_MAX;
  const retryAfterSeconds = Math.max(1, Math.ceil(windowMs / 1000));

  return rateLimit({
    windowMs,
    max: safeMax,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => String(req.user?._id || req.firebaseUser?.uid || req.ip),
    handler: (_req, res) => {
      res.status(429).json({
        success: false,
        status: 'RATE_LIMITED',
        message: `Too many AI requests. Please wait ${retryAfterSeconds} seconds before trying again.`,
        retryAfterSeconds,
      });
    },
  });
}

function validatePreferencesPayload(mode, preferences) {
  if (preferences === undefined || preferences === null) {
    if (mode === 'plan') {
      return {
        valid: false,
        message: 'Study preferences (daysAvailable and hoursPerDay) are required for study plans.',
      };
    }
    return { valid: true, cleaned: {} };
  }

  if (typeof preferences !== 'object' || Array.isArray(preferences)) {
    return { valid: false, message: 'preferences must be a JSON object.' };
  }

  const hasPlanFields =
    mode === 'plan' ||
    preferences.daysAvailable !== undefined ||
    preferences.hoursPerDay !== undefined ||
    preferences.preferredLanguage !== undefined ||
    preferences.strongTopics !== undefined ||
    preferences.weakTopics !== undefined;

  if (!hasPlanFields) {
    return { valid: true, cleaned: {} };
  }

  try {
    const validated = validateScheduleInputs({
      daysAvailable: preferences.daysAvailable ?? 5,
      hoursPerDay: preferences.hoursPerDay ?? 2,
      preferredLanguage: preferences.preferredLanguage,
      strongTopics: preferences.strongTopics,
      weakTopics: preferences.weakTopics,
    });

    // Reject overlapping weak and strong topics
    const weakSet = new Set(validated.weakTopics.map((t) => t.toLowerCase()));
    const overlap = validated.strongTopics.find((t) => weakSet.has(t.toLowerCase()));
    if (overlap) {
      return {
        valid: false,
        message: `"${overlap}" cannot be selected as both a weak topic and a strong topic.`,
      };
    }

    if (
      mode === 'plan' &&
      (preferences.daysAvailable === undefined || preferences.hoursPerDay === undefined)
    ) {
      return {
        valid: false,
        message: 'Both daysAvailable (1-30) and hoursPerDay (0.5-12) are required.',
      };
    }

    return {
      valid: true,
      cleaned: {
        daysAvailable: preferences.daysAvailable !== undefined ? validated.daysAvailable : undefined,
        hoursPerDay: preferences.hoursPerDay !== undefined ? validated.hoursPerDay : undefined,
        preferredLanguage: validated.preferredLanguage,
        strongTopics: validated.strongTopics,
        weakTopics: validated.weakTopics,
      },
    };
  } catch (err) {
    if (err instanceof StudyPlannerError) {
      return { valid: false, message: err.message };
    }
    return { valid: false, message: 'Invalid study preferences.' };
  }
}

function mapAgentStatusToHttpCode(result) {
  if (result.success) {
    return 200;
  }

  switch (result.status) {
    case 'INVALID_INPUT':
      return 400;
    case 'INVALID_COMPANY':
      return result.message === 'Selected company was not found.' ? 404 : 400;
    case 'INACTIVE_COMPANY':
      return 404;
    case 'QUOTA_EXCEEDED':
      return 429;
    case 'MISSING_GEMINI_CONFIG':
    case 'GEMINI_CONFIGURATION_ERROR':
    case 'MODEL_UNAVAILABLE':
      return 503;
    case 'AGENT_TIMEOUT':
      return 504;
    case 'INSUFFICIENT_EVIDENCE':
    case 'EMPTY_RESPONSE':
    case 'BLOCKED_RESPONSE':
    case 'TOOL_LIMIT_REACHED':
      return 200;
    default:
      return 500;
  }
}

function sanitizePublicAgentResponse(result, mode) {
  return {
    success: Boolean(result.success),
    status: result.status || (result.success ? 'SUCCESS' : 'AGENT_EXECUTION_ERROR'),
    mode: result.mode || mode,
    companyName: result.companyName || null,
    message: result.message || undefined,
    answer: typeof result.answer === 'string' ? result.answer : '',
    sources: Array.isArray(result.sources)
      ? result.sources.map((s) => ({
          sourceId: s.sourceId,
          companyName: s.companyName,
          experienceId: s.experienceId,
          pageNumber: s.pageNumber,
          year: s.year ?? null,
          role: s.role || '',
          label: s.label,
        }))
      : [],
    activities: Array.isArray(result.activities)
      ? result.activities.map((a) => ({
          toolName: a.toolName,
          label: a.label,
          status: a.status,
          durationMs: a.durationMs,
        }))
      : [],
    topicStatistics: Array.isArray(result.topicStatistics) ? result.topicStatistics : [],
    reportedQuestions: Array.isArray(result.reportedQuestions) ? result.reportedQuestions : [],
    studyPlan: result.studyPlan || null,
    coverage: result.coverage || {
      totalExperiences: 0,
      eligibleExperiences: 0,
      failedExperiences: 0,
      excludedExperiences: 0,
    },
  };
}

export function createAiAgentHandler({
  runAgentFn = runPlacementAgent,
  isValidObjectIdFn = (id) => mongoose.Types.ObjectId.isValid(id),
} = {}) {
  return async function handleCompanyAgent(req, res) {
    try {
      if (!req.user || !req.firebaseUser) {
        return res.status(401).json({
          success: false,
          status: 'UNAUTHORIZED',
          message: 'Authentication required.',
        });
      }

      const companyId = String(req.params.companyId || '').trim();
      if (!companyId || !isValidObjectIdFn(companyId)) {
        return res.status(400).json({
          success: false,
          status: 'INVALID_COMPANY',
          message: 'A valid company ID is required.',
        });
      }

      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        return res.status(400).json({
          success: false,
          status: 'INVALID_INPUT',
          message: 'Request body must be a JSON object.',
        });
      }

      const serializedSize = Buffer.byteLength(JSON.stringify(req.body), 'utf8');
      if (serializedSize > MAX_BODY_BYTES) {
        return res.status(413).json({
          success: false,
          status: 'PAYLOAD_TOO_LARGE',
          message: 'Request payload exceeds the maximum allowed size.',
        });
      }

      const mode = typeof req.body.mode === 'string' ? req.body.mode.trim() : 'ask';
      if (!AGENT_MODES.includes(mode)) {
        return res.status(400).json({
          success: false,
          status: 'INVALID_INPUT',
          message: `Unsupported mode. Allowed modes: ${AGENT_MODES.join(', ')}.`,
        });
      }

      const rawMessage = req.body.message === undefined ? '' : req.body.message;
      if (typeof rawMessage !== 'string') {
        return res.status(400).json({
          success: false,
          status: 'INVALID_INPUT',
          message: 'message must be a string.',
        });
      }

      const message = rawMessage.trim();
      if (message.length > MAX_MESSAGE_LENGTH) {
        return res.status(400).json({
          success: false,
          status: 'INVALID_INPUT',
          message: `Question cannot exceed ${MAX_MESSAGE_LENGTH} characters.`,
        });
      }

      if (mode === 'ask' && !message) {
        return res.status(400).json({
          success: false,
          status: 'INVALID_INPUT',
          message: 'Please enter a placement question.',
        });
      }

      const prefsCheck = validatePreferencesPayload(mode, req.body.preferences);
      if (!prefsCheck.valid) {
        return res.status(400).json({
          success: false,
          status: 'INVALID_PREFERENCES',
          message: prefsCheck.message,
        });
      }

      const agentResult = await runAgentFn({
        companyId,
        message,
        mode,
        preferences: prefsCheck.cleaned,
      });

      const httpCode = mapAgentStatusToHttpCode(agentResult);
      return res.status(httpCode).json(sanitizePublicAgentResponse(agentResult, mode));
    } catch (error) {
      console.error('AI controller error:', error?.code || error?.name || 'INTERNAL_ERROR');
      return res.status(500).json({
        success: false,
        status: 'AGENT_EXECUTION_ERROR',
        message: 'Unable to process AI request right now. Please try again later.',
      });
    }
  };
}

export function createCompanyAnalysisHandler({
  analysisFn = runDeterministicExperienceAnalysis,
  isValidObjectIdFn = (id) => mongoose.Types.ObjectId.isValid(id),
} = {}) {
  return async function handleCompanyAnalysis(req, res) {
    try {
      if (!req.user || !req.firebaseUser) {
        return res.status(401).json({
          success: false,
          status: 'UNAUTHORIZED',
          message: 'Authentication required.',
        });
      }

      const companyId = String(req.params.companyId || '').trim();
      if (!companyId || !isValidObjectIdFn(companyId)) {
        return res.status(400).json({
          success: false,
          status: 'INVALID_COMPANY',
          message: 'A valid company ID is required.',
        });
      }

      const result = await analysisFn({ companyId });
      const httpCode = mapAgentStatusToHttpCode(result);
      return res.status(httpCode).json(sanitizePublicAgentResponse(result, 'analyse'));
    } catch (error) {
      console.error('AI analysis error:', error?.code || error?.name || 'INTERNAL_ERROR');
      return res.status(500).json({
        success: false,
        status: 'AGENT_EXECUTION_ERROR',
        message: 'Unable to complete deterministic experience analysis right now.',
      });
    }
  };
}

export function createCompanyInsightsHandler({
  insightsFn = generateCompanyInsights,
  isValidObjectIdFn = (id) => mongoose.Types.ObjectId.isValid(id),
} = {}) {
  return async function handleCompanyInsights(req, res) {
    try {
      if (!req.user || !req.firebaseUser) {
        return res.status(401).json({
          success: false,
          status: 'UNAUTHORIZED',
          message: 'Authentication required.',
        });
      }

      const companyId = String(req.params.companyId || '').trim();
      if (!companyId || !isValidObjectIdFn(companyId)) {
        return res.status(400).json({
          success: false,
          status: 'INVALID_COMPANY',
          message: 'A valid company ID is required.',
        });
      }

      const result = await insightsFn({ companyId });
      const httpCode = mapAgentStatusToHttpCode(result);
      return res.status(httpCode).json({
        success: Boolean(result.success),
        status: result.status,
        companyName: result.companyName || null,
        message: result.message || undefined,
        insights: typeof result.insights === 'string' ? result.insights : '',
        sources: Array.isArray(result.sources)
          ? result.sources.map((s) => ({
              sourceId: s.sourceId,
              companyName: s.companyName,
              experienceId: s.experienceId,
              pageNumber: s.pageNumber,
              year: s.year ?? null,
              role: s.role || '',
              label: s.label,
            }))
          : [],
      });
    } catch (error) {
      console.error('AI insights error:', error?.code || error?.name || 'INTERNAL_ERROR');
      return res.status(500).json({
        success: false,
        status: 'AGENT_EXECUTION_ERROR',
        message: 'Unable to generate AI preparation insights right now.',
      });
    }
  };
}
