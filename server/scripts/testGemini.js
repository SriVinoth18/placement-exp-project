import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { getGeminiModel, isGeminiConfigured } from '../config/gemini.js';
import { generateAIResponse } from '../services/geminiService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const TEST_PROMPT = 'Respond with exactly: PlaceVault AI connected successfully';

async function runConnectionTest() {
  const configured = isGeminiConfigured();
  const model = getGeminiModel();

  console.log('--- PlaceVault Gemini Connection Test ---');
  console.log(`API key configured: ${configured ? 'Yes' : 'No'}`);
  console.log(`Selected model: ${model}`);

  if (!configured) {
    console.log('Connection status: Failed');
    console.error('Error: GEMINI_API_KEY is missing in server/.env');
    process.exitCode = 1;
    return;
  }

  try {
    const responseText = await generateAIResponse(TEST_PROMPT, {
      model,
      maxOutputTokens: 64,
      timeoutMs: 15000,
    });

    console.log('Connection status: Connected');
    console.log(`Gemini response: ${responseText}`);
  } catch (error) {
    console.log('Connection status: Failed');
    console.error(`Error [${error.code || 'UNKNOWN'}]: ${error.message}`);
    process.exitCode = 1;
  }
}

runConnectionTest();
