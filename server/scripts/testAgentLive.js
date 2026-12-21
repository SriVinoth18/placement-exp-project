import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { getGeminiClient, getGeminiModel, isGeminiConfigured } from '../config/gemini.js';
import { runPlacementAgent } from '../services/placementAgent.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const SYNTHETIC_COMPANY = {
  _id: '507f1f77bcf86cd799439099',
  name: 'NovaSoft (Synthetic)',
  slug: 'novasoft-synthetic',
  description: 'Synthetic technology company fixture for safe Gemini tool-calling verification.',
  website: 'https://careers.novasoft.example',
  isActive: true,
  rounds: [
    {
      order: 1,
      name: 'Online Coding Assessment',
      description: 'Two algorithmic coding problems focusing on arrays and strings.',
      duration: '90 mins',
      tips: 'Focus on edge cases and O(n) time complexity.',
    },
    {
      order: 2,
      name: 'Technical Interview',
      description: 'Discussion on coding solutions, DBMS normalization, and OOPS.',
      duration: '45 mins',
      tips: 'Be prepared to dry-run code.',
    },
  ],
};

async function runLiveAgentTest() {
  const model = getGeminiModel();
  console.log('--- PlaceVault Live Gemini Function-Calling Test (Synthetic Fixture) ---');
  console.log(`Model name: ${model}`);

  if (!isGeminiConfigured()) {
    console.log('Status: FAILED (GEMINI_API_KEY is not configured)');
    process.exitCode = 1;
    return;
  }

  const client = getGeminiClient();
  const result = await runPlacementAgent({
    companyId: SYNTHETIC_COMPANY._id,
    message: 'What coding problems were reported in the available placement experiences?',
    mode: 'ask',
    deps: {
      findCompanyById: async () => SYNTHETIC_COMPANY,
      countExperiences: async () => 2,
      geminiClient: client,
      model,
      retrieveRelevantKnowledge: async () => ({
        success: true,
        status: 'SUCCESS',
        companyName: SYNTHETIC_COMPANY.name,
        totalExperiences: 2,
        processedExperiences: 2,
        failedExperiences: 0,
        excludedForPrivacy: 0,
        totalChunks: 2,
        cacheHit: false,
        results: [
          {
            experienceId: 'syn_exp_1',
            pageNumber: 1,
            chunkIndex: 0,
            year: 2025,
            role: 'Software Developer',
            similarityScore: 0.79,
            text: 'Round 1 Online Coding Assessment included two problems: (1) Find the subarray with maximum sum (Kadane algorithm), and (2) Check whether two strings are anagrams.',
          },
          {
            experienceId: 'syn_exp_2',
            pageNumber: 2,
            chunkIndex: 0,
            year: 2024,
            role: 'Graduate Engineer',
            similarityScore: 0.64,
            text: 'In the coding round, seniors reported reversing a linked list in groups of K and solving a frequency count problem using hash maps.',
          },
        ],
      }),
      analyzeCompanyTopics: async () => ({
        success: true,
        status: 'SUCCESS',
        companyName: SYNTHETIC_COMPANY.name,
        totalExperiences: 2,
        analysisType: 'topic_mentions',
        topics: [
          { topic: 'Coding', mentionCount: 2, totalExperiences: 2, percentage: 100 },
          { topic: 'Arrays', mentionCount: 1, totalExperiences: 2, percentage: 50 },
          { topic: 'Strings', mentionCount: 1, totalExperiences: 2, percentage: 50 },
        ],
      }),
    },
  });

  const executedTools = result.activities.map((a) => a.toolName);
  const sourceLabels = result.sources.map((s) => `[${s.sourceId}] ${s.label}`);

  console.log(`Executed tools: ${executedTools.length ? executedTools.join(', ') : 'None'}`);
  console.log(`Model calls: ${result.meta?.modelCalls ?? 0}`);
  console.log(`Processing time: ${result.meta?.processingTimeMs ?? 0} ms`);
  console.log(`Validated sources: ${sourceLabels.length ? sourceLabels.join(' | ') : 'None'}`);

  if (!result.success || executedTools.length === 0) {
    console.log(`Status: FAILED (${result.status}: ${result.message || 'No tools executed'})`);
    process.exitCode = 1;
    return;
  }

  console.log('Safe synthetic answer:');
  console.log(result.answer);
  console.log('Status: PASSED');
}

runLiveAgentTest();
