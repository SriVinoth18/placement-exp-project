import { getGeminiClient, getGeminiModel, isGeminiConfigured } from '../config/gemini.js';

const DEFAULT_MAX_OUTPUT_TOKENS = 1024;
const DEFAULT_TIMEOUT_MS = 20000;

export class GeminiServiceError extends Error {
  constructor(message, { code = 'GEMINI_ERROR', statusCode = 500 } = {}) {
    super(message);
    this.name = 'GeminiServiceError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function classifyGeminiError(err) {
  if (err instanceof GeminiServiceError) {
    return err;
  }

  const status = err?.status || err?.statusCode || err?.cause?.status;
  const rawMessage = String(err?.message || '').toLowerCase();
  const errorCode = String(err?.code || err?.cause?.code || '').toUpperCase();

  if (err?.name === 'AbortError' || rawMessage.includes('aborted') || rawMessage.includes('timeout')) {
    return new GeminiServiceError('Gemini API request timed out. Please try again.', {
      code: 'GEMINI_TIMEOUT',
      statusCode: 504,
    });
  }

  if (
    rawMessage.includes('api key') ||
    rawMessage.includes('api_key_invalid') ||
    rawMessage.includes('permission denied') ||
    status === 401 ||
    status === 403
  ) {
    return new GeminiServiceError('Invalid or unauthorized Gemini API key.', {
      code: 'GEMINI_INVALID_API_KEY',
      statusCode: 401,
    });
  }

  if (
    status === 429 ||
    rawMessage.includes('resource_exhausted') ||
    rawMessage.includes('quota') ||
    rawMessage.includes('rate limit')
  ) {
    return new GeminiServiceError('Gemini API rate limit or quota exceeded. Please try again later.', {
      code: 'GEMINI_RATE_LIMIT',
      statusCode: 429,
    });
  }

  if (
    status === 404 ||
    status === 503 ||
    rawMessage.includes('not found') ||
    rawMessage.includes('not_found') ||
    rawMessage.includes('unavailable') ||
    rawMessage.includes('overloaded') ||
    rawMessage.includes('model') && rawMessage.includes('not supported')
  ) {
    return new GeminiServiceError('Configured Gemini model is currently unavailable.', {
      code: 'GEMINI_MODEL_UNAVAILABLE',
      statusCode: 503,
    });
  }

  if (
    errorCode === 'ENOTFOUND' ||
    errorCode === 'ECONNREFUSED' ||
    errorCode === 'ECONNRESET' ||
    errorCode === 'ETIMEDOUT' ||
    rawMessage.includes('fetch failed') ||
    rawMessage.includes('network')
  ) {
    return new GeminiServiceError('Network error while connecting to Gemini API.', {
      code: 'GEMINI_NETWORK_ERROR',
      statusCode: 503,
    });
  }

  return new GeminiServiceError('Unexpected error while generating AI response.', {
    code: 'GEMINI_API_ERROR',
    statusCode: typeof status === 'number' && status >= 400 ? status : 502,
  });
}

/**
 * Generates a text response from Gemini for a validated prompt.
 * Designed for reuse in future RAG and function-calling workflows.
 */
export async function generateAIResponse(prompt, options = {}) {
  if (typeof prompt !== 'string' || !prompt.trim()) {
    throw new GeminiServiceError('Prompt must be a non-empty string.', {
      code: 'INVALID_PROMPT',
      statusCode: 400,
    });
  }

  if (!isGeminiConfigured()) {
    throw new GeminiServiceError('Gemini API key is not configured.', {
      code: 'GEMINI_NOT_CONFIGURED',
      statusCode: 503,
    });
  }

  const client = getGeminiClient();
  if (!client) {
    throw new GeminiServiceError('Gemini client could not be initialized.', {
      code: 'GEMINI_NOT_CONFIGURED',
      statusCode: 503,
    });
  }

  const model = options.model?.trim() || getGeminiModel();
  const maxOutputTokens = options.maxOutputTokens || DEFAULT_MAX_OUTPUT_TOKENS;
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;

  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const config = {
      maxOutputTokens,
      abortSignal: controller.signal,
      httpOptions: { timeout: timeoutMs },
    };

    if (options.systemInstruction) {
      config.systemInstruction = options.systemInstruction;
    }
    if (options.tools) {
      config.tools = options.tools;
    }
    if (typeof options.temperature === 'number') {
      config.temperature = options.temperature;
    }

    const response = await client.models.generateContent({
      model,
      contents: prompt.trim(),
      config,
    });

    const text = response?.text?.trim();
    if (!text) {
      throw new GeminiServiceError('Gemini returned an empty response.', {
        code: 'GEMINI_EMPTY_RESPONSE',
        statusCode: 502,
      });
    }

    return text;
  } catch (err) {
    throw classifyGeminiError(err);
  } finally {
    clearTimeout(timeoutHandle);
  }
}
