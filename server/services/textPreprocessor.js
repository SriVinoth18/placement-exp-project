const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'being', 'but', 'by',
  'can', 'could', 'did', 'do', 'does', 'doing', 'done', 'during', 'each',
  'for', 'from', 'further', 'had', 'has', 'have', 'having', 'he', 'her',
  'here', 'hers', 'herself', 'him', 'himself', 'his', 'how', 'i', 'if',
  'in', 'into', 'is', 'it', 'its', 'itself', 'just', 'me', 'might', 'more',
  'most', 'must', 'my', 'myself', 'no', 'nor', 'not', 'now', 'of', 'off',
  'on', 'once', 'only', 'or', 'other', 'our', 'ours', 'ourselves', 'out',
  'over', 'own', 'same', 'she', 'should', 'so', 'some', 'such', 'than',
  'that', 'the', 'their', 'theirs', 'them', 'themselves', 'then', 'there',
  'these', 'they', 'this', 'those', 'through', 'to', 'too', 'under', 'until',
  'up', 'very', 'was', 'we', 'were', 'what', 'when', 'where', 'which',
  'while', 'who', 'whom', 'why', 'will', 'with', 'would', 'you', 'your',
  'yours', 'yourself', 'yourselves', 'also', 'about', 'after', 'before',
  'between', 'both', 'few', 'many', 'much', 'several', 'tell', 'me',
]);

// Technical terms explicitly preserved even when short (1-3 chars)
export const PRESERVED_TECHNICAL_TERMS = new Set([
  'c',
  'c++',
  'c#',
  '.net',
  'node.js',
  'java',
  'javascript',
  'python',
  'sql',
  'dbms',
  'oops',
  'oop',
  'os',
  'cn',
  'dsa',
  'hr',
  'ai',
  'ml',
  'gcd',
  'tcs',
  'nqt',
]);

// Transparent, bounded domain-specific synonym/abbreviation expansions
export const DOMAIN_SYNONYMS = Object.freeze({
  oop: ['object', 'oriented', 'programming'],
  oops: ['object', 'oriented', 'programming'],
  dbms: ['database', 'management', 'systems'],
  dsa: ['data', 'structures', 'algorithms'],
  hr: ['human', 'resources'],
  coding: ['programming'],
  aptitude: ['quantitative', 'aptitude'],
});

const REDACTED_MARKER_REGEX = /\[REDACTED_[A-Z_]+\]/gi;

// Matches special technical tokens first (c++, c#, .net, node.js), then normal alphanumeric words
const TOKEN_EXTRACTOR_REGEX =
  /(?:(?<![a-z0-9])c\+\+(?![a-z0-9+])|(?<![a-z0-9])c#(?![a-z0-9#])|(?<![a-z0-9])\.net\b|\bnode\.js\b|\b[a-z0-9]+(?:[._-][a-z0-9]+)*\b)/gi;

/**
 * Normalizes raw text for indexing/querying without stripping special technical markers.
 */
export function normalizeText(text) {
  if (typeof text !== 'string' || !text.trim()) {
    return '';
  }

  return text
    .replace(REDACTED_MARKER_REGEX, ' ')
    .replace(/\r\n?/g, '\n')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Tokenizes normalized text while preserving technical tokens like C, C++, C#, .NET, Node.js.
 */
export function tokenize(text) {
  const normalized = normalizeText(text);
  if (!normalized) {
    return [];
  }

  const rawMatches = normalized.match(TOKEN_EXTRACTOR_REGEX) || [];
  const cleaned = [];

  for (const raw of rawMatches) {
    const token = raw.replace(/^[-_]+|[-_]+$/g, '');
    if (!token) continue;

    // Split hyphenated/underscored non-special tokens into parts if needed while preserving node.js/.net
    if (token === '.net' || token === 'node.js' || token === 'c++' || token === 'c#') {
      cleaned.push(token);
      continue;
    }

    if (token.includes('_') || token.includes('-')) {
      const parts = token.split(/[_-]+/).filter(Boolean);
      for (const part of parts) {
        cleaned.push(part);
      }
      continue;
    }

    // Strip trailing dots on normal words while preserving versioned/dotted identifiers only when meaningful
    const trimmed = token.replace(/^\.+|\.+$/g, '');
    if (trimmed) {
      cleaned.push(trimmed);
    }
  }

  return cleaned;
}

/**
 * Runs the complete normalization, stop-word filtering, short-term preservation,
 * and bounded domain synonym expansion pipeline.
 */
export function preprocessText(text, { expandSynonyms = true } = {}) {
  const rawTokens = tokenize(text);
  if (!rawTokens.length) {
    return [];
  }

  const output = [];

  for (const token of rawTokens) {
    if (STOP_WORDS.has(token)) {
      continue;
    }

    const isPreserved = PRESERVED_TECHNICAL_TERMS.has(token);

    // Filter single-character noise unless explicitly preserved (e.g., "c")
    if (!isPreserved && token.length < 2) {
      continue;
    }

    // Filter pure 1-2 digit standalone numbers that carry little semantic weight unless preserved
    if (!isPreserved && /^\d+$/.test(token) && token.length < 4) {
      continue;
    }

    output.push(token);

    if (expandSynonyms && Object.prototype.hasOwnProperty.call(DOMAIN_SYNONYMS, token)) {
      const expansions = DOMAIN_SYNONYMS[token];
      for (const expToken of expansions) {
        if (expToken !== token) {
          output.push(expToken);
        }
      }
    }
  }

  return output;
}

/**
 * Preprocesses a student query using the exact same normalization pipeline as documents.
 */
export function preprocessQuery(query, options = {}) {
  return preprocessText(query, options);
}
