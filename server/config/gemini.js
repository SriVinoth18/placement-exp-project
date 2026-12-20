import { GoogleGenAI } from '@google/genai';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.1-flash-lite';

let cachedClient = null;
let cachedApiKey = null;

/**
 * Returns the configured Gemini model name, falling back to the default model.
 */
export function getGeminiModel() {
  const configured = process.env.GEMINI_MODEL?.trim();
  return configured || DEFAULT_GEMINI_MODEL;
}

/**
 * Returns true if GEMINI_API_KEY is set and non-empty.
 */
export function isGeminiConfigured() {
  return Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim());
}

/**
 * Lazily creates and returns a reusable GoogleGenAI client instance.
 * Returns null if GEMINI_API_KEY is not configured so Express startup never crashes.
 */
export function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return null;
  }

  // Re-initialize only if client does not exist yet or env key changed
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({ apiKey });
    cachedApiKey = apiKey;
  }

  return cachedClient;
}
