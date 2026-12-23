import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';

import { createAiRouter } from '../routes/ai.js';
import {
  createAiAgentHandler,
  createCompanyAnalysisHandler,
  createCompanyInsightsHandler,
  createUserAiRateLimiter,
} from '../controllers/aiController.js';
import {
  generateCompanyInsights,
  runDeterministicExperienceAnalysis,
  runPlacementAgent,
} from '../services/placementAgent.js';
import { extractStructuredReportedQuestions } from '../services/reportedQuestionsExtractor.js';
import { createKnowledgeCache } from '../services/knowledgeCache.js';

const COMPANY_WIPRO = {
  _id: '507f1f77bcf86cd799439021',
  name: 'Wipro',
  slug: 'wipro',
  description: 'IT services and consulting.',
  website: 'https://careers.wipro.example',
  isActive: true,
  rounds: [
    { order: 1, name: 'Online Assessment', description: 'Aptitude and coding', duration: '90 mins', tips: '' },
  ],
};

const COMPANY_ZOHO = {
  _id: '507f1f77bcf86cd799439022',
  name: 'Zoho',
  slug: 'zoho',
  description: 'Cloud software suite.',
  website: 'https://careers.zoho.example',
  isActive: true,
  rounds: [
    { order: 1, name: 'Programming Round', description: 'C/Java problem solving', duration: '120 mins', tips: '' },
  ],
};

const INACTIVE_COMPANY = {
  _id: '507f1f77bcf86cd799439023',
  name: 'ArchivedCo',
  slug: 'archivedco',
  isActive: false,
  rounds: [],
};

function startTestServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${address.port}`,
      });
    });
  });
}

async function postJson(url, body, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  return { status: res.status, data };
}

async function runApiTests() {
  const companyMap = new Map([
    [COMPANY_WIPRO._id, COMPANY_WIPRO],
    [COMPANY_ZOHO._id, COMPANY_ZOHO],
    [INACTIVE_COMPANY._id, INACTIVE_COMPANY],
  ]);

  let geminiMode = 'normal';

  const mockGeminiClient = {
    models: {
      generateContent: async ({ contents }) => {
        if (geminiMode === 'quota') {
          const err = new Error('Resource exhausted');
          err.status = 429;
          throw err;
        }
        if (geminiMode === 'timeout') {
          const err = new Error('Request aborted');
          err.name = 'AbortError';
          throw err;
        }
        if (geminiMode === 'missing_config') {
          const err = new Error('API key invalid');
          err.status = 401;
          throw err;
        }

        const firstPrompt = contents?.[0]?.parts?.[0]?.text || '';
        const hasToolOutputs = contents.length > 1;

        if (!hasToolOutputs) {
          if (firstPrompt.includes('evidence-based analysis')) {
            return {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [
                      { functionCall: { id: 'fc_1', name: 'getTopicFrequency', args: {} } },
                      {
                        functionCall: {
                          id: 'fc_2',
                          name: 'searchPlacementExperiences',
                          args: { query: 'coding technical HR aptitude projects', topK: 4 },
                        },
                      },
                    ],
                  },
                },
              ],
            };
          }
          if (firstPrompt.includes('preparation schedule') || firstPrompt.includes('study plan')) {
            return {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [
                      { functionCall: { id: 'fc_plan', name: 'generateStudySchedule', args: {} } },
                    ],
                  },
                },
              ],
            };
          }
          return {
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [
                    {
                      functionCall: {
                        id: 'fc_ask',
                        name: 'searchPlacementExperiences',
                        args: { query: firstPrompt, topK: 4 },
                      },
                    },
                  ],
                },
              },
            ],
          };
        }

        // Second turn: summarize based on tool response
        const lastParts = contents[contents.length - 1]?.parts || [];
        const searchPart = lastParts.find(
          (p) => p.functionResponse?.name === 'searchPlacementExperiences'
        );
        const searchOutput = searchPart?.functionResponse?.response?.output;

        if (searchOutput?.status === 'NO_RELEVANT_RESULTS') {
          return {
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [{ text: 'No available senior experiences mention that topic.' }],
                },
              },
            ],
          };
        }

        if (lastParts.some((p) => p.functionResponse?.name === 'generateStudySchedule')) {
          return {
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [{ text: 'Here is your personalized study plan.' }],
                },
              },
            ],
          };
        }

        const companyName = searchOutput?.companyName || 'the company';
        return {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: `Based on ${companyName} senior experiences [S1].` }],
              },
            },
          ],
        };
      },
    },
  };

  const mockRetrieve = async ({ companyId, query }) => {
    const comp = companyMap.get(String(companyId));
    if (query.toLowerCase().includes('blockchain')) {
      return {
        success: true,
        status: 'NO_RELEVANT_RESULTS',
        companyName: comp.name,
        totalExperiences: 1,
        processedExperiences: 1,
        failedExperiences: 0,
        excludedForPrivacy: 0,
        totalChunks: 1,
        results: [],
      };
    }

    const passageByCompany =
      comp.name === 'Wipro'
        ? 'Coding round asked matrix rotation and palindrome check. HR asked about relocation.'
        : 'Zoho round asked C pointer manipulation and custom hash map implementation.';

    return {
      success: true,
      status: 'SUCCESS',
      companyName: comp.name,
      totalExperiences: 2,
      processedExperiences: 2,
      failedExperiences: 0,
      excludedForPrivacy: 0,
      totalChunks: 2,
      results: [
        {
          experienceId: `exp_${comp.slug}_1`,
          pageNumber: 1,
          chunkIndex: 0,
          year: 2025,
          role: 'Software Engineer',
          similarityScore: 0.78,
          text: passageByCompany,
        },
      ],
    };
  };

  const mockAnalyzeTopics = async ({ companyId }) => {
    const comp = companyMap.get(String(companyId));
    return {
      success: true,
      status: 'SUCCESS',
      companyName: comp.name,
      totalExperiences: 2,
      analysisType: 'topic_mentions',
      topics:
        comp.name === 'Wipro'
          ? [
              { topic: 'Coding', mentionCount: 2, totalExperiences: 2, percentage: 100 },
              { topic: 'HR Questions', mentionCount: 1, totalExperiences: 2, percentage: 50 },
            ]
          : [
              { topic: 'Coding', mentionCount: 2, totalExperiences: 2, percentage: 100 },
              { topic: 'Data Structures', mentionCount: 2, totalExperiences: 2, percentage: 100 },
            ],
    };
  };

  const testAuthMiddleware = (req, res, next) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return res.status(401).json({ message: 'Authentication required' });
    }
    const uid = authHeader.replace('Bearer ', '').trim();
    req.firebaseUser = { uid };
    req.user = { _id: uid, firebaseUid: uid, role: 'student' };
    next();
  };

  let cacheBuilds = 0;
  const sharedCache = createKnowledgeCache({
    processor: async (exp, comp) => {
      cacheBuilds += 1;
      const text =
        comp.name === 'Wipro'
          ? [
              'For Coding, they asked me to solve Sort array elements based on\ntheir frequency and time complexity analysis.',
              '(I preferred java)',
              'NETWORKS, DBMS, OOPs) subjects',
              'Discussion of DBMS, Computer Networks, OOPs.',
              'Are you willing to relocate and work night shifts?Finally, I was selected for the ninja role.',
            ].join('\n')
          : [
              'Coding round included reversing a linked list and checking edge cases.',
              'Aptitude covered percentages and ratios.',
            ].join('\n');

      return {
        success: true,
        sanitization: { needsReview: false, reviewFlags: [] },
        chunks: [
          {
            companyId: String(comp._id),
            companyName: comp.name,
            experienceId: String(exp._id),
            chunkIndex: 0,
            pageNumber: exp._id.endsWith('2') ? 2 : 1,
            year: 2025,
            role: 'Software Engineer',
            text,
          },
        ],
      };
    },
  });

  const mockExperiencesByCompany = {
    [COMPANY_WIPRO._id]: [
      { _id: 'wipro_exp_1', company: COMPANY_WIPRO._id, year: 2025, role: 'Engineer', updatedAt: new Date(), downloadCount: 0 },
      { _id: 'wipro_exp_2', company: COMPANY_WIPRO._id, year: 2024, role: 'Engineer', updatedAt: new Date(), downloadCount: 0 },
    ],
    [COMPANY_ZOHO._id]: [
      { _id: 'zoho_exp_1', company: COMPANY_ZOHO._id, year: 2025, role: 'Developer', updatedAt: new Date(), downloadCount: 0 },
    ],
  };

  const analysisDeps = {
    findCompanyById: async (id) => companyMap.get(String(id)) || null,
    findExperiencesByCompany: async (id) => mockExperiencesByCompany[String(id)] || [],
  };

  const app = express();
  const router = createAiRouter({
    authMiddleware: testAuthMiddleware,
    rateLimiter: createUserAiRateLimiter({ max: 20, windowMs: 60000 }),
    agentHandler: createAiAgentHandler({
      runAgentFn: (params) =>
        runPlacementAgent({
          ...params,
          deps: {
            findCompanyById: async (id) => companyMap.get(String(id)) || null,
            countExperiences: async () => 2,
            geminiClient: geminiMode === 'null_client' ? null : mockGeminiClient,
            retrieveRelevantKnowledge: mockRetrieve,
            analyzeCompanyTopics: mockAnalyzeTopics,
          },
        }),
    }),
    analysisHandler: createCompanyAnalysisHandler({
      analysisFn: ({ companyId }) =>
        runDeterministicExperienceAnalysis({
          companyId,
          deps: analysisDeps,
          cache: sharedCache,
        }),
    }),
    insightsHandler: createCompanyInsightsHandler({
      insightsFn: ({ companyId }) =>
        generateCompanyInsights({
          companyId,
          deps: {
            ...analysisDeps,
            geminiClient: geminiMode === 'null_client' ? null : mockGeminiClient,
          },
          cache: sharedCache,
        }),
    }),
  });
  app.use('/api/ai', router);

  const { server, baseUrl } = await startTestServer(app);

  try {
    // 1. Missing authentication -> 401
    {
      const res = await postJson(`${baseUrl}/api/ai/companies/${COMPANY_WIPRO._id}/agent`, {
        mode: 'ask',
        message: 'What coding questions?',
      });
      assert.equal(res.status, 401);
    }

    // 2. Invalid company ID -> 400; Missing/Inactive company -> 404
    {
      const badId = await postJson(
        `${baseUrl}/api/ai/companies/not-an-object-id/agent`,
        { mode: 'ask', message: 'Hi' },
        { Authorization: 'Bearer user_1' }
      );
      assert.equal(badId.status, 400);

      const missing = await postJson(
        `${baseUrl}/api/ai/companies/507f1f77bcf86cd799439099/agent`,
        { mode: 'ask', message: 'Hi' },
        { Authorization: 'Bearer user_1' }
      );
      assert.equal(missing.status, 404);

      const inactive = await postJson(
        `${baseUrl}/api/ai/companies/${INACTIVE_COMPANY._id}/agent`,
        { mode: 'ask', message: 'Hi' },
        { Authorization: 'Bearer user_1' }
      );
      assert.equal(inactive.status, 404);
    }

    // 3. Invalid preferences -> 400
    {
      const badDays = await postJson(
        `${baseUrl}/api/ai/companies/${COMPANY_WIPRO._id}/agent`,
        {
          mode: 'plan',
          preferences: { daysAvailable: 45, hoursPerDay: 3 },
        },
        { Authorization: 'Bearer user_1' }
      );
      assert.equal(badDays.status, 400);
      assert.equal(badDays.data.status, 'INVALID_PREFERENCES');

      const overlapTopics = await postJson(
        `${baseUrl}/api/ai/companies/${COMPANY_WIPRO._id}/agent`,
        {
          mode: 'plan',
          preferences: {
            daysAvailable: 5,
            hoursPerDay: 3,
            weakTopics: ['Arrays'],
            strongTopics: ['Arrays'],
          },
        },
        { Authorization: 'Bearer user_1' }
      );
      assert.equal(overlapTopics.status, 400);
      assert.equal(overlapTopics.data.status, 'INVALID_PREFERENCES');
    }

    // 4. Successful Ask AI + Dynamic multi-company isolation (Wipro vs Zoho)
    {
      const wiproAsk = await postJson(
        `${baseUrl}/api/ai/companies/${COMPANY_WIPRO._id}/agent`,
        { mode: 'ask', message: 'What coding questions were asked?' },
        { Authorization: 'Bearer user_1' }
      );
      assert.equal(wiproAsk.status, 200);
      assert.equal(wiproAsk.data.success, true);
      assert.equal(wiproAsk.data.companyName, 'Wipro');
      assert.ok(wiproAsk.data.answer.includes('Wipro'));
      assert.equal(wiproAsk.data.sources[0].companyName, 'Wipro');

      const zohoAsk = await postJson(
        `${baseUrl}/api/ai/companies/${COMPANY_ZOHO._id}/agent`,
        { mode: 'ask', message: 'What coding questions were asked?' },
        { Authorization: 'Bearer user_1' }
      );
      assert.equal(zohoAsk.status, 200);
      assert.equal(zohoAsk.data.companyName, 'Zoho');
      assert.ok(zohoAsk.data.answer.includes('Zoho'));
      assert.equal(zohoAsk.data.sources[0].companyName, 'Zoho');
    }

    // 5. Successful Experience Analysis (topicStatistics + structured reportedQuestions)
    {
      const analysis = await postJson(
        `${baseUrl}/api/ai/companies/${COMPANY_WIPRO._id}/agent`,
        { mode: 'analyse' },
        { Authorization: 'Bearer user_1' }
      );
      assert.equal(analysis.status, 200);
      assert.equal(analysis.data.success, true);
      assert.equal(analysis.data.topicStatistics.length, 2);
      assert.ok(analysis.data.reportedQuestions.some((g) => g.category === 'Coding'));
      assert.ok(analysis.data.reportedQuestions.some((g) => g.category === 'HR'));
    }

    // 6. Successful Study Plan (meaningfully reflects language + deterministic hours)
    {
      const planRes = await postJson(
        `${baseUrl}/api/ai/companies/${COMPANY_ZOHO._id}/agent`,
        {
          mode: 'plan',
          preferences: {
            daysAvailable: 5,
            hoursPerDay: 3,
            preferredLanguage: 'C++',
            weakTopics: ['DSA'],
            strongTopics: ['SQL'],
          },
        },
        { Authorization: 'Bearer user_1' }
      );
      assert.equal(planRes.status, 200);
      assert.equal(planRes.data.success, true);
      assert.equal(planRes.data.studyPlan.days.length, 5);
      assert.equal(planRes.data.studyPlan.totalPlannedMinutes, 900);
      assert.ok(
        planRes.data.studyPlan.prioritizedTopics.some((t) =>
          t.topic.includes('C++ Coding Practice')
        )
      );
    }

    // 7. Insufficient / No matching knowledge
    {
      const noMatch = await postJson(
        `${baseUrl}/api/ai/companies/${COMPANY_WIPRO._id}/agent`,
        { mode: 'ask', message: 'Were blockchain questions asked?' },
        { Authorization: 'Bearer user_1' }
      );
      assert.equal(noMatch.status, 200);
      assert.equal(noMatch.data.sources.length, 0);
    }

    // 8. Gemini errors (Quota 429, Timeout 504, Missing config 503)
    {
      geminiMode = 'quota';
      const qRes = await postJson(
        `${baseUrl}/api/ai/companies/${COMPANY_WIPRO._id}/agent`,
        { mode: 'ask', message: 'Hello?' },
        { Authorization: 'Bearer user_1' }
      );
      assert.equal(qRes.status, 429);
      assert.equal(qRes.data.status, 'QUOTA_EXCEEDED');

      geminiMode = 'timeout';
      const tRes = await postJson(
        `${baseUrl}/api/ai/companies/${COMPANY_WIPRO._id}/agent`,
        { mode: 'ask', message: 'Hello?' },
        { Authorization: 'Bearer user_1' }
      );
      assert.equal(tRes.status, 504);
      assert.equal(tRes.data.status, 'AGENT_TIMEOUT');

      geminiMode = 'null_client';
      const mRes = await postJson(
        `${baseUrl}/api/ai/companies/${COMPANY_WIPRO._id}/agent`,
        { mode: 'ask', message: 'Hello?' },
        { Authorization: 'Bearer user_1' }
      );
      assert.equal(mRes.status, 503);
      assert.equal(mRes.data.status, 'MISSING_GEMINI_CONFIG');
      geminiMode = 'normal';
    }

    // 10. Deterministic Experience Analysis stays available even when Gemini times out or hits quota
    {
      geminiMode = 'timeout';
      const detRes = await fetch(`${baseUrl}/api/ai/companies/${COMPANY_WIPRO._id}/analysis`, {
        headers: { Authorization: 'Bearer user_1' },
      });
      const detData = await detRes.json();
      assert.equal(detRes.status, 200);
      assert.equal(detData.success, true);
      assert.equal(detData.companyName, 'Wipro');
      assert.ok(detData.topicStatistics.length > 0);
      assert.ok(detData.sources.length === 2);
      // Distinct document labels (Experience 1 vs Experience 2)
      assert.ok(detData.sources[0].label.includes('Experience 1'));
      assert.ok(detData.sources[1].label.includes('Experience 2'));

      // Verify insights fail gracefully without breaking deterministic analysis, and cache prevents re-extraction
      const insTimeout = await postJson(
        `${baseUrl}/api/ai/companies/${COMPANY_WIPRO._id}/insights`,
        {},
        { Authorization: 'Bearer user_1' }
      );
      assert.equal(insTimeout.status, 504);
      assert.equal(insTimeout.data.status, 'AGENT_TIMEOUT');

      geminiMode = 'quota';
      const insQuota = await postJson(
        `${baseUrl}/api/ai/companies/${COMPANY_WIPRO._id}/insights`,
        {},
        { Authorization: 'Bearer user_1' }
      );
      assert.equal(insQuota.status, 429);
      assert.equal(insQuota.data.status, 'QUOTA_EXCEEDED');

      const detAgain = await fetch(`${baseUrl}/api/ai/companies/${COMPANY_WIPRO._id}/analysis`, {
        headers: { Authorization: 'Bearer user_1' },
      });
      assert.equal(detAgain.status, 200);
      assert.equal(cacheBuilds, 2, 'Cached company knowledge must not re-extract PDFs on repeat requests');

      // Zoho analysis remains strictly isolated from Wipro
      const zohoDet = await fetch(`${baseUrl}/api/ai/companies/${COMPANY_ZOHO._id}/analysis`, {
        headers: { Authorization: 'Bearer user_1' },
      });
      const zohoData = await zohoDet.json();
      assert.equal(zohoDet.status, 200);
      assert.equal(zohoData.companyName, 'Zoho');
      assert.ok(zohoData.sources.every((s) => s.companyName === 'Zoho'));
      geminiMode = 'normal';
    }

    // 11. Reported question extraction quality (complete sentences, fragment removal, classification, dedup)
    {
      const extracted = extractStructuredReportedQuestions([
        {
          sourceId: 'S1',
          passage: [
            '(I preferred java)',
            'NETWORKS, DBMS, OOPs) subjects',
            'For Coding, they asked me to solve Length of the character\nof a string without using built-in helpers.',
            'Time complexity and edge cases were also discussed during coding.',
            'DBMS, Computer Networks, OOPs.',
            'Are you open to relocation and night shifts?Finally, I was selected for the ninja role.',
            'Aptitude covered percentages and ratios.',
            'Time complexity and edge cases were discussed during coding.',
          ].join('\n'),
        },
      ]);

      const allItems = extracted.flatMap((g) => g.items.map((i) => ({ ...i, category: g.category })));
      // Incomplete fragments & selection outcomes must be excluded
      assert.ok(!allItems.some((i) => i.text.includes('I preferred java')));
      assert.ok(!allItems.some((i) => i.text.includes('OOPs) subjects')));
      assert.ok(!allItems.some((i) => i.text.includes('selected for the ninja')));

      // Time complexity & edge cases must be Coding, NOT Aptitude
      const aptitudeItems = extracted.find((g) => g.category === 'Aptitude')?.items || [];
      assert.ok(!aptitudeItems.some((i) => /time complexity|edge cases/i.test(i.text)));
      assert.ok(aptitudeItems.some((i) => /percentages and ratios/i.test(i.text)));

      // Complete coding sentence reconstructed & duplicate filtered
      const codingItems = extracted.find((g) => g.category === 'Coding')?.items || [];
      assert.ok(codingItems.some((i) => i.text.includes('Length of the character of a string')));
      assert.equal(
        codingItems.filter((i) => /time complexity/i.test(i.text)).length,
        1,
        'Duplicate time complexity question must be deduplicated'
      );

      // Technical topic-only mention labeled honestly & HR preserved without selection outcome
      const techItems = extracted.find((g) => g.category === 'Technical')?.items || [];
      assert.ok(techItems.some((i) => i.text.includes('Discussion of DBMS, Computer Networks, OOPs')));
      const hrItems = extracted.find((g) => g.category === 'HR')?.items || [];
      assert.ok(hrItems.some((i) => /relocation and night shifts/i.test(i.text)));
      assert.ok(allItems.every((i) => i.sourceId === 'S1'));
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  // 9. Per-user Rate Limiting (isolated 2-req/min server)
  {
    const limitedApp = express();
    limitedApp.use(
      '/api/ai',
      createAiRouter({
        authMiddleware: testAuthMiddleware,
        rateLimiter: createUserAiRateLimiter({ max: 2, windowMs: 60000 }),
        agentHandler: createAiAgentHandler({
          runAgentFn: async ({ companyId, mode }) => ({
            success: true,
            status: 'SUCCESS',
            mode,
            companyName: companyMap.get(String(companyId)).name,
            answer: 'OK',
            sources: [],
            activities: [],
            topicStatistics: [],
            reportedQuestions: [],
            studyPlan: null,
            coverage: { totalExperiences: 1, eligibleExperiences: 1, failedExperiences: 0, excludedExperiences: 0 },
          }),
        }),
      })
    );

    const { server: rlServer, baseUrl: rlUrl } = await startTestServer(limitedApp);
    try {
      const r1 = await postJson(
        `${rlUrl}/api/ai/companies/${COMPANY_WIPRO._id}/agent`,
        { mode: 'ask', message: 'Q1' },
        { Authorization: 'Bearer user_rate' }
      );
      const r2 = await postJson(
        `${rlUrl}/api/ai/companies/${COMPANY_WIPRO._id}/agent`,
        { mode: 'ask', message: 'Q2' },
        { Authorization: 'Bearer user_rate' }
      );
      const r3 = await postJson(
        `${rlUrl}/api/ai/companies/${COMPANY_WIPRO._id}/agent`,
        { mode: 'ask', message: 'Q3' },
        { Authorization: 'Bearer user_rate' }
      );
      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      assert.equal(r3.status, 429);
      assert.equal(r3.data.status, 'RATE_LIMITED');
      assert.ok(r3.data.retryAfterSeconds > 0);
    } finally {
      await new Promise((resolve) => rlServer.close(resolve));
    }
  }

  console.log('PlaceVault AI API & integration test suite: All 9 suites passed');
}

runApiTests().catch((err) => {
  console.error('AI API test failed:', err);
  process.exitCode = 1;
});
