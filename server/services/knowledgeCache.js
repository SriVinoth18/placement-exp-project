import { processExperienceKnowledge } from './knowledgeProcessor.js';
import { preprocessText } from './textPreprocessor.js';
import { buildTfIdfIndex } from './tfidfService.js';

const DEFAULT_TTL_MS = 15 * 60 * 1000; // 15 minutes
const DEFAULT_MAX_ENTRIES = 25;
const DEFAULT_MAX_TOTAL_BYTES = 20 * 1024 * 1024; // 20 MB bounded content limit
const DEFAULT_CONCURRENCY_LIMIT = 2;

/**
 * Processes an array of items using at most `limit` concurrent async workers.
 */
export async function processWithConcurrencyLimit(
  items = [],
  limit = DEFAULT_CONCURRENCY_LIMIT,
  workerFn
) {
  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }

  const concurrency = Math.max(1, Math.min(limit, items.length));
  const results = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const currentIdx = nextIndex;
      nextIndex += 1;
      results[currentIdx] = await workerFn(items[currentIdx], currentIdx);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return results;
}

function buildExperienceAssetKey(exp) {
  return [
    String(exp._id),
    String(exp.company?._id || exp.company || ''),
    exp.cloudinaryPublicId || '',
    exp.cloudinaryUrl || exp.pdfUrl || '',
    exp.fileName || '',
    exp.year ?? '',
    exp.role || '',
    exp.title || '',
    exp.description || '',
  ].join('|');
}

function buildCorpusDescriptor(experiences = []) {
  const sorted = [...experiences].sort((a, b) =>
    String(a._id).localeCompare(String(b._id))
  );

  const assetKeys = sorted.map((exp) => buildExperienceAssetKey(exp));
  const metaMap = new Map();
  for (const exp of sorted) {
    metaMap.set(String(exp._id), {
      assetKey: buildExperienceAssetKey(exp),
      updatedAt: exp.updatedAt ? new Date(exp.updatedAt).getTime() : 0,
      downloadCount: Number(exp.downloadCount || 0),
    });
  }

  return {
    sorted,
    corpusKey: assetKeys.join('||'),
    metaMap,
  };
}

function hasCorpusChanged(cachedEntry, newMetaMap) {
  if (!cachedEntry || cachedEntry.metaMap.size !== newMetaMap.size) {
    return true;
  }

  for (const [expId, newMeta] of newMetaMap.entries()) {
    const oldMeta = cachedEntry.metaMap.get(expId);
    if (!oldMeta) {
      return true;
    }

    if (oldMeta.assetKey !== newMeta.assetKey) {
      return true;
    }

    // If updatedAt changed while downloadCount did not increase, treat as non-download edit
    if (newMeta.updatedAt !== oldMeta.updatedAt && newMeta.downloadCount === oldMeta.downloadCount) {
      return true;
    }
  }

  return false;
}

function estimatePayloadBytes(data) {
  let bytes = 0;
  for (const chunk of data.eligibleChunks || []) {
    bytes += Buffer.byteLength(chunk.text || '', 'utf8') + 256;
  }
  for (const doc of data.eligibleDocuments || []) {
    bytes += Buffer.byteLength(doc.combinedText || '', 'utf8') + 128;
  }
  return bytes;
}

/**
 * Creates a bounded, TTL + LRU in-memory cache for sanitized company knowledge.
 */
export function createKnowledgeCache({
  ttlMs = DEFAULT_TTL_MS,
  maxEntries = DEFAULT_MAX_ENTRIES,
  maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES,
  concurrencyLimit = DEFAULT_CONCURRENCY_LIMIT,
  processor = processExperienceKnowledge,
} = {}) {
  const entries = new Map();
  const inFlightCompanies = new Map();
  const inFlightExperiences = new Map();
  let totalBytes = 0;
  let hits = 0;
  let misses = 0;

  function deleteEntry(companyKey) {
    const existing = entries.get(companyKey);
    if (!existing) return false;
    totalBytes = Math.max(0, totalBytes - existing.approxBytes);
    entries.delete(companyKey);
    return true;
  }

  function evictIfNeeded(incomingBytes) {
    while (
      entries.size > 0 &&
      (entries.size >= maxEntries || totalBytes + incomingBytes > maxTotalBytes)
    ) {
      const oldestKey = entries.keys().next().value;
      deleteEntry(oldestKey);
    }
  }

  async function processSingleExperienceDeduplicated(exp, company) {
    const expKey = `${exp._id}:${buildExperienceAssetKey(exp)}`;
    if (inFlightExperiences.has(expKey)) {
      return inFlightExperiences.get(expKey);
    }

    const promise = (async () => {
      try {
        const result = await processor(exp, company);
        return { expId: String(exp._id), exp, result };
      } catch (err) {
        return {
          expId: String(exp._id),
          exp,
          result: {
            success: false,
            status: 'EXTRACTION_FAILED',
            error: err?.message || 'Processing failed',
            chunks: [],
          },
        };
      }
    })().finally(() => {
      inFlightExperiences.delete(expKey);
    });

    inFlightExperiences.set(expKey, promise);
    return promise;
  }

  async function getOrBuildCompanyKnowledge({ company, experiences = [] }) {
    if (!company || company.isActive === false) {
      if (company?._id) {
        deleteEntry(String(company._id));
      }
      return {
        eligible: false,
        cacheHit: false,
        totalExperiences: 0,
        processedExperiences: 0,
        failedExperiences: 0,
        excludedForPrivacy: 0,
        eligibleChunks: [],
        eligibleDocuments: [],
        tfidfIndex: buildTfIdfIndex([]),
      };
    }

    const companyKey = String(company._id);
    const { sorted, corpusKey, metaMap } = buildCorpusDescriptor(experiences);

    const existing = entries.get(companyKey);
    if (existing) {
      const isExpired = Date.now() - existing.createdAt > ttlMs;
      if (isExpired || hasCorpusChanged(existing, metaMap)) {
        deleteEntry(companyKey);
      } else {
        // Refresh LRU order and update latest observed downloadCount/updatedAt
        entries.delete(companyKey);
        existing.metaMap = metaMap;
        entries.set(companyKey, existing);
        hits += 1;
        return {
          ...existing.data,
          cacheHit: true,
        };
      }
    }

    misses += 1;
    const flightKey = `${companyKey}:${corpusKey}`;
    if (inFlightCompanies.has(flightKey)) {
      const sharedResult = await inFlightCompanies.get(flightKey);
      return {
        ...sharedResult,
        cacheHit: false,
      };
    }

    const buildPromise = (async () => {
      const processedOutcomes = await processWithConcurrencyLimit(
        sorted,
        concurrencyLimit,
        (exp) => processSingleExperienceDeduplicated(exp, company)
      );

      let processedExperiences = 0;
      let failedExperiences = 0;
      let excludedForPrivacy = 0;
      const eligibleChunks = [];
      const eligibleDocuments = [];
      const failedItems = [];

      for (const outcome of processedOutcomes) {
        const { expId, exp, result } = outcome;
        if (!result || !result.success) {
          failedExperiences += 1;
          failedItems.push({
            experienceId: expId,
            status: result?.status || 'FAILED',
          });
          continue;
        }

        // Exclude documents with unresolved privacy review flags
        if (result.sanitization?.needsReview) {
          excludedForPrivacy += 1;
          continue;
        }

        processedExperiences += 1;

        const safeChunks = (result.chunks || [])
          .filter((chunk) => typeof chunk?.text === 'string' && chunk.text.trim().length > 0)
          .map((chunk) => ({
            companyId: companyKey,
            companyName: String(company.name || chunk.companyName || ''),
            experienceId: expId,
            chunkIndex: chunk.chunkIndex,
            pageNumber: chunk.pageNumber,
            year: chunk.year ?? exp.year ?? null,
            role: chunk.role ?? '',
            text: chunk.text,
            tokens: preprocessText(chunk.text),
          }));

        eligibleChunks.push(...safeChunks);
        eligibleDocuments.push({
          experienceId: expId,
          year: exp.year ?? null,
          role: safeChunks[0]?.role || '',
          combinedText: safeChunks.map((c) => c.text).join('\n\n'),
        });
      }

      const tfidfIndex = buildTfIdfIndex(eligibleChunks);

      const data = {
        eligible: true,
        totalExperiences: sorted.length,
        processedExperiences,
        failedExperiences,
        excludedForPrivacy,
        failedItems,
        eligibleChunks,
        eligibleDocuments,
        tfidfIndex,
      };

      // Never cache results when any PDF failed so errors are never persisted
      if (failedExperiences === 0) {
        const approxBytes = estimatePayloadBytes(data);
        if (approxBytes <= maxTotalBytes) {
          evictIfNeeded(approxBytes);
          entries.set(companyKey, {
            createdAt: Date.now(),
            metaMap,
            approxBytes,
            data,
          });
          totalBytes += approxBytes;
        }
      }

      return data;
    })().finally(() => {
      inFlightCompanies.delete(flightKey);
    });

    inFlightCompanies.set(flightKey, buildPromise);
    const built = await buildPromise;
    return {
      ...built,
      cacheHit: false,
    };
  }

  return {
    getOrBuildCompanyKnowledge,
    invalidateCompany(companyId) {
      return deleteEntry(String(companyId));
    },
    clear() {
      entries.clear();
      totalBytes = 0;
      hits = 0;
      misses = 0;
    },
    getStats() {
      return {
        entries: entries.size,
        maxEntries,
        totalBytes,
        maxTotalBytes,
        ttlMs,
        hits,
        misses,
      };
    },
  };
}

export const knowledgeCache = createKnowledgeCache();

export function invalidateCompanyCache(companyId) {
  return knowledgeCache.invalidateCompany(companyId);
}

export function clearKnowledgeCache() {
  knowledgeCache.clear();
}

export function getKnowledgeCacheStats() {
  return knowledgeCache.getStats();
}
