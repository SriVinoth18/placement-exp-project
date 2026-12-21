import mongoose from 'mongoose';
import Company from '../models/Company.js';
import Experience from '../models/Experience.js';
import { knowledgeCache as defaultKnowledgeCache } from './knowledgeCache.js';
import { preprocessQuery } from './textPreprocessor.js';
import { rankDocuments } from './tfidfService.js';

const DEFAULT_TOP_K = 4;
const MAX_TOP_K = 10;
const NEAR_DUPLICATE_JACCARD_THRESHOLD = 0.72;

function computeTokenJaccard(tokensA = [], tokensB = []) {
  if (!tokensA.length || !tokensB.length) {
    return 0;
  }

  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let intersection = 0;

  const [smaller, larger] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  for (const token of smaller) {
    if (larger.has(token)) {
      intersection += 1;
    }
  }

  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

/**
 * Selects topK ranked results while suppressing near-duplicate chunks
 * produced by overlapping page/paragraph windows within the same experience.
 */
export function selectTopDistinctResults(ranked = [], topK = DEFAULT_TOP_K) {
  const selected = [];
  const selectedTokensByExp = new Map();

  for (const candidate of ranked) {
    if (selected.length >= topK) {
      break;
    }

    const expId = String(candidate.doc.experienceId || '');
    const candidateTokens = candidate.tokens || [];
    const existingForExp = selectedTokensByExp.get(expId) || [];

    const isNearDuplicate = existingForExp.some(
      (prevTokens) =>
        computeTokenJaccard(candidateTokens, prevTokens) >= NEAR_DUPLICATE_JACCARD_THRESHOLD
    );

    if (isNearDuplicate) {
      continue;
    }

    selected.push({
      experienceId: expId,
      pageNumber: candidate.doc.pageNumber,
      chunkIndex: candidate.doc.chunkIndex,
      year: candidate.doc.year ?? null,
      role: candidate.doc.role || '',
      text: candidate.doc.text,
      similarityScore: Number(candidate.similarityScore.toFixed(4)),
    });

    existingForExp.push(candidateTokens);
    selectedTokensByExp.set(expId, existingForExp);
  }

  return selected;
}

/**
 * Retrieves the top-K most relevant sanitized knowledge chunks for a specific active company
 * using TF-IDF vectorization and Cosine Similarity.
 */
export async function retrieveRelevantKnowledge({
  companyId,
  query,
  topK = DEFAULT_TOP_K,
  maxExperiences = null,
  cache = defaultKnowledgeCache,
} = {}) {
  const startedAt = Date.now();

  if (!companyId || !mongoose.Types.ObjectId.isValid(String(companyId))) {
    return {
      success: false,
      status: 'INVALID_COMPANY_ID',
      message: 'A valid companyId is required.',
      results: [],
      processingTimeMs: Date.now() - startedAt,
    };
  }

  if (typeof query !== 'string' || !query.trim()) {
    return {
      success: false,
      status: 'INVALID_QUERY',
      message: 'A non-empty query string is required.',
      results: [],
      processingTimeMs: Date.now() - startedAt,
    };
  }

  const boundedTopK = Math.min(Math.max(1, Number(topK) || DEFAULT_TOP_K), MAX_TOP_K);

  const company = await Company.findOne({
    _id: companyId,
    isActive: true,
  })
    .select('_id name slug isActive')
    .lean();

  if (!company) {
    return {
      success: false,
      status: 'COMPANY_NOT_FOUND',
      message: 'Company not found or inactive.',
      results: [],
      processingTimeMs: Date.now() - startedAt,
    };
  }

  const experienceDocs = await Experience.find({ company: company._id })
    .select(
      '_id company title year role description cloudinaryUrl cloudinaryPublicId pdfUrl fileName downloadCount updatedAt createdAt'
    )
    .sort({ createdAt: -1 })
    .lean();

  const experiences =
    typeof maxExperiences === 'number' && maxExperiences > 0
      ? experienceDocs.slice(0, maxExperiences)
      : experienceDocs;

  if (experiences.length === 0) {
    return {
      success: true,
      status: 'EMPTY_KNOWLEDGE_BASE',
      companyName: company.name,
      totalExperiences: 0,
      processedExperiences: 0,
      failedExperiences: 0,
      excludedForPrivacy: 0,
      totalChunks: 0,
      cacheHit: false,
      message: 'No placement experience PDFs are available for this company yet.',
      results: [],
      processingTimeMs: Date.now() - startedAt,
    };
  }

  const corpus = await cache.getOrBuildCompanyKnowledge({ company, experiences });

  if (corpus.processedExperiences === 0 && corpus.failedExperiences > 0 && corpus.excludedForPrivacy === 0) {
    return {
      success: false,
      status: 'PROCESSING_FAILED',
      companyName: company.name,
      totalExperiences: corpus.totalExperiences,
      processedExperiences: 0,
      failedExperiences: corpus.failedExperiences,
      excludedForPrivacy: corpus.excludedForPrivacy,
      totalChunks: 0,
      cacheHit: corpus.cacheHit,
      failedItems: corpus.failedItems,
      message: 'Failed to extract readable knowledge from the available experience PDFs.',
      results: [],
      processingTimeMs: Date.now() - startedAt,
    };
  }

  if (corpus.eligibleChunks.length === 0) {
    return {
      success: true,
      status: 'EMPTY_KNOWLEDGE_BASE',
      companyName: company.name,
      totalExperiences: corpus.totalExperiences,
      processedExperiences: corpus.processedExperiences,
      failedExperiences: corpus.failedExperiences,
      excludedForPrivacy: corpus.excludedForPrivacy,
      totalChunks: 0,
      cacheHit: corpus.cacheHit,
      message: 'No eligible sanitized knowledge chunks are available for this company.',
      results: [],
      processingTimeMs: Date.now() - startedAt,
    };
  }

  const queryTokens = preprocessQuery(query);
  if (queryTokens.length === 0) {
    return {
      success: true,
      status: 'NO_RELEVANT_RESULTS',
      companyName: company.name,
      totalExperiences: corpus.totalExperiences,
      processedExperiences: corpus.processedExperiences,
      failedExperiences: corpus.failedExperiences,
      excludedForPrivacy: corpus.excludedForPrivacy,
      totalChunks: corpus.eligibleChunks.length,
      cacheHit: corpus.cacheHit,
      message: 'No relevant information found for the given query.',
      results: [],
      processingTimeMs: Date.now() - startedAt,
    };
  }

  const { ranked } = rankDocuments(queryTokens, corpus.tfidfIndex);
  const results = selectTopDistinctResults(ranked, boundedTopK);

  if (results.length === 0) {
    return {
      success: true,
      status: 'NO_RELEVANT_RESULTS',
      companyName: company.name,
      totalExperiences: corpus.totalExperiences,
      processedExperiences: corpus.processedExperiences,
      failedExperiences: corpus.failedExperiences,
      excludedForPrivacy: corpus.excludedForPrivacy,
      totalChunks: corpus.eligibleChunks.length,
      cacheHit: corpus.cacheHit,
      message: 'No matching placement knowledge found for this query.',
      results: [],
      processingTimeMs: Date.now() - startedAt,
    };
  }

  return {
    success: true,
    status: 'SUCCESS',
    companyName: company.name,
    totalExperiences: corpus.totalExperiences,
    processedExperiences: corpus.processedExperiences,
    failedExperiences: corpus.failedExperiences,
    excludedForPrivacy: corpus.excludedForPrivacy,
    totalChunks: corpus.eligibleChunks.length,
    cacheHit: corpus.cacheHit,
    results,
    processingTimeMs: Date.now() - startedAt,
  };
}
