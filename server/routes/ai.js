import express, { Router } from 'express';
import { verifyFirebaseToken } from '../middleware/verifyFirebaseToken.js';
import {
  createAiAgentHandler,
  createCompanyAnalysisHandler,
  createCompanyInsightsHandler,
  createUserAiRateLimiter,
} from '../controllers/aiController.js';

export function createAiRouter({
  authMiddleware = verifyFirebaseToken,
  rateLimiter = createUserAiRateLimiter(),
  agentHandler = createAiAgentHandler(),
  analysisHandler = createCompanyAnalysisHandler(),
  insightsHandler = createCompanyInsightsHandler(),
} = {}) {
  const router = Router();

  router.use(express.json({ limit: '16kb' }));
  router.use(authMiddleware);
  router.get('/companies/:companyId/analysis', rateLimiter, analysisHandler);
  router.post('/companies/:companyId/insights', rateLimiter, insightsHandler);
  router.post('/companies/:companyId/agent', rateLimiter, agentHandler);

  return router;
}

export default createAiRouter();
