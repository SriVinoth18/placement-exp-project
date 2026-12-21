import { preprocessQuery, preprocessText } from './textPreprocessor.js';

/**
 * Computes Term Frequency: TF(t, d) = count(t, d) / totalTerms(d).
 * Returns a sparse Map<string, number>.
 */
export function computeTermFrequency(tokens = []) {
  const tfMap = new Map();
  if (!Array.isArray(tokens) || tokens.length === 0) {
    return tfMap;
  }

  const totalTerms = tokens.length;
  for (const token of tokens) {
    tfMap.set(token, (tfMap.get(token) || 0) + 1);
  }

  for (const [term, count] of tfMap.entries()) {
    tfMap.set(term, count / totalTerms);
  }

  return tfMap;
}

/**
 * Computes Document Frequency: DF(t) = number of documents containing term t at least once.
 */
export function computeDocumentFrequency(tokenizedDocs = []) {
  const dfMap = new Map();
  if (!Array.isArray(tokenizedDocs) || tokenizedDocs.length === 0) {
    return dfMap;
  }

  for (const tokens of tokenizedDocs) {
    if (!Array.isArray(tokens) || tokens.length === 0) continue;
    const uniqueTerms = new Set(tokens);
    for (const term of uniqueTerms) {
      dfMap.set(term, (dfMap.get(term) || 0) + 1);
    }
  }

  return dfMap;
}

/**
 * Computes smoothed Inverse Document Frequency:
 * IDF(t) = log((N + 1) / (DF(t) + 1)) + 1
 * Smooth +1 prevents division by zero and ensures single-document corpora have IDF >= 1.
 */
export function computeInverseDocumentFrequency(dfMap, totalDocs) {
  const idfMap = new Map();
  if (!(dfMap instanceof Map) || totalDocs <= 0) {
    return idfMap;
  }

  for (const [term, df] of dfMap.entries()) {
    const idf = Math.log((totalDocs + 1) / (df + 1)) + 1;
    idfMap.set(term, idf);
  }

  return idfMap;
}

/**
 * Computes Euclidean L2 magnitude of a sparse TF-IDF vector Map.
 */
export function computeVectorMagnitude(vectorMap) {
  if (!(vectorMap instanceof Map) || vectorMap.size === 0) {
    return 0;
  }

  let sumSquares = 0;
  for (const weight of vectorMap.values()) {
    sumSquares += weight * weight;
  }
  return Math.sqrt(sumSquares);
}

/**
 * Constructs a sparse TF-IDF vector Map for a token array using an existing IDF vocabulary.
 * Unseen terms not present in idfMap are ignored safely.
 */
export function buildTfIdfVector(tokens = [], idfMap = new Map()) {
  const vector = new Map();
  if (!Array.isArray(tokens) || tokens.length === 0 || !(idfMap instanceof Map) || idfMap.size === 0) {
    return { vector, magnitude: 0 };
  }

  const tfMap = computeTermFrequency(tokens);
  for (const [term, tf] of tfMap.entries()) {
    const idf = idfMap.get(term);
    if (typeof idf === 'number' && Number.isFinite(idf)) {
      const weight = tf * idf;
      if (weight > 0) {
        vector.set(term, weight);
      }
    }
  }

  return {
    vector,
    magnitude: computeVectorMagnitude(vector),
  };
}

/**
 * Builds an in-memory sparse TF-IDF index over an array of documents/chunks.
 * Each item may provide precomputed `tokens` or raw `text`.
 */
export function buildTfIdfIndex(documents = [], tokenizer = preprocessText) {
  if (!Array.isArray(documents) || documents.length === 0) {
    return {
      totalDocs: 0,
      vocabularySize: 0,
      idfMap: new Map(),
      entries: [],
    };
  }

  const tokenizedDocs = documents.map((doc) =>
    Array.isArray(doc.tokens) ? doc.tokens : tokenizer(doc.text || '')
  );

  const totalDocs = tokenizedDocs.length;
  const dfMap = computeDocumentFrequency(tokenizedDocs);
  const idfMap = computeInverseDocumentFrequency(dfMap, totalDocs);

  const entries = documents.map((doc, idx) => {
    const tokens = tokenizedDocs[idx];
    const { vector, magnitude } = buildTfIdfVector(tokens, idfMap);
    return {
      doc,
      tokens,
      vector,
      magnitude,
    };
  });

  return {
    totalDocs,
    vocabularySize: idfMap.size,
    idfMap,
    entries,
  };
}

/**
 * Converts a student query string (or token array) into a sparse TF-IDF vector
 * using the indexed corpus vocabulary and IDF weights.
 */
export function buildQueryVector(queryOrTokens, index, queryTokenizer = preprocessQuery) {
  if (!index || !(index.idfMap instanceof Map) || index.idfMap.size === 0) {
    return { vector: new Map(), magnitude: 0, tokens: [] };
  }

  const tokens = Array.isArray(queryOrTokens)
    ? queryOrTokens
    : queryTokenizer(String(queryOrTokens || ''));

  if (tokens.length === 0) {
    return { vector: new Map(), magnitude: 0, tokens: [] };
  }

  const { vector, magnitude } = buildTfIdfVector(tokens, index.idfMap);
  return { vector, magnitude, tokens };
}

/**
 * Computes Cosine Similarity between two sparse TF-IDF vector Maps:
 * sim(A, B) = (A dot B) / (||A|| * ||B||)
 * Safely returns 0 for zero-magnitude vectors and clamps rounding noise to [0, 1].
 */
export function computeCosineSimilarity(vecA, vecB, magA = null, magB = null) {
  if (!(vecA instanceof Map) || !(vecB instanceof Map) || vecA.size === 0 || vecB.size === 0) {
    return 0;
  }

  const normA = typeof magA === 'number' ? magA : computeVectorMagnitude(vecA);
  const normB = typeof magB === 'number' ? magB : computeVectorMagnitude(vecB);

  if (normA <= 0 || normB <= 0 || !Number.isFinite(normA) || !Number.isFinite(normB)) {
    return 0;
  }

  // Iterate over the smaller sparse Map for efficiency
  const [smaller, larger] = vecA.size <= vecB.size ? [vecA, vecB] : [vecB, vecA];
  let dotProduct = 0;
  for (const [term, weightA] of smaller.entries()) {
    const weightB = larger.get(term);
    if (typeof weightB === 'number') {
      dotProduct += weightA * weightB;
    }
  }

  if (dotProduct <= 0) {
    return 0;
  }

  const similarity = dotProduct / (normA * normB);
  if (!Number.isFinite(similarity)) {
    return 0;
  }

  return Math.min(1, Math.max(0, similarity));
}

/**
 * Scores and ranks all indexed documents against a query in descending relevance order.
 * Excludes zero-similarity results and uses deterministic tie-breaking.
 */
export function rankDocuments(queryOrTokens, index, { minScore = 0 } = {}) {
  const { vector: queryVec, magnitude: queryMag, tokens: queryTokens } = buildQueryVector(
    queryOrTokens,
    index
  );

  if (queryMag <= 0 || queryVec.size === 0 || !index?.entries?.length) {
    return {
      queryTokens,
      ranked: [],
    };
  }

  const scored = [];
  for (const entry of index.entries) {
    if (entry.magnitude <= 0 || entry.vector.size === 0) {
      continue;
    }

    const score = computeCosineSimilarity(queryVec, entry.vector, queryMag, entry.magnitude);
    if (score > 0 && score >= minScore) {
      scored.push({
        doc: entry.doc,
        tokens: entry.tokens,
        similarityScore: score,
      });
    }
  }

  scored.sort((a, b) => {
    if (b.similarityScore !== a.similarityScore) {
      return b.similarityScore - a.similarityScore;
    }
    const pageA = typeof a.doc.pageNumber === 'number' ? a.doc.pageNumber : Number.MAX_SAFE_INTEGER;
    const pageB = typeof b.doc.pageNumber === 'number' ? b.doc.pageNumber : Number.MAX_SAFE_INTEGER;
    if (pageA !== pageB) {
      return pageA - pageB;
    }
    const chunkA = typeof a.doc.chunkIndex === 'number' ? a.doc.chunkIndex : Number.MAX_SAFE_INTEGER;
    const chunkB = typeof b.doc.chunkIndex === 'number' ? b.doc.chunkIndex : Number.MAX_SAFE_INTEGER;
    if (chunkA !== chunkB) {
      return chunkA - chunkB;
    }
    const idA = String(a.doc.experienceId || a.doc.id || '');
    const idB = String(b.doc.experienceId || b.doc.id || '');
    return idA.localeCompare(idB);
  });

  return {
    queryTokens,
    ranked: scored,
  };
}
