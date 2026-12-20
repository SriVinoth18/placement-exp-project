import { extractExperiencePdf } from './pdfExtractor.js';
import { sanitizePages, sanitizeText } from './textSanitizer.js';

const DEFAULT_MIN_CHUNK_CHARS = 800;
const DEFAULT_MAX_CHUNK_CHARS = 1200;
const DEFAULT_OVERLAP_CHARS = 120;

const ROUND_HEADING_REGEX =
  /^(?:round\s*\d+[:.\-\s].*|stage\s*\d+[:.\-\s].*|(?:online\s+assessment|coding\s+round|aptitude\s+round|technical\s+(?:interview|round)(?:\s*\d+)?|managerial\s+round|hr\s+(?:interview|round)|group\s+discussion)(?:\s*[:\-].*)?)$/i;

function splitOversizedBlock(block, maxChars) {
  if (block.length <= maxChars) {
    return [block];
  }

  const sentences = block.split(/(?<=[.!?])\s+(?=[A-Z0-9\[])/);
  if (sentences.length === 1) {
    // Fall back to line or word splitting if a block has no sentence punctuation
    const words = block.split(/\s+/);
    const parts = [];
    let current = '';
    for (const word of words) {
      if (current && current.length + 1 + word.length > maxChars) {
        parts.push(current.trim());
        current = word;
      } else {
        current = current ? `${current} ${word}` : word;
      }
    }
    if (current.trim()) {
      parts.push(current.trim());
    }
    return parts;
  }

  const parts = [];
  let current = '';
  for (const sentence of sentences) {
    if (sentence.length > maxChars) {
      if (current.trim()) {
        parts.push(current.trim());
        current = '';
      }
      parts.push(...splitOversizedBlock(sentence, maxChars));
      continue;
    }

    if (current && current.length + 1 + sentence.length > maxChars) {
      parts.push(current.trim());
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current.trim()) {
    parts.push(current.trim());
  }
  return parts;
}

function splitPageIntoBlocks(pageText, maxChars) {
  // Split on blank lines first; keep Q&A or short headings paired when merging
  const rawParagraphs = pageText
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const blocks = [];
  for (const para of rawParagraphs) {
    if (para.length <= maxChars) {
      blocks.push(para);
    } else {
      // Try splitting along single newlines first to avoid splitting individual questions
      const lines = para.split('\n').map((l) => l.trim()).filter(Boolean);
      let buffer = '';
      for (const line of lines) {
        if (line.length > maxChars) {
          if (buffer.trim()) {
            blocks.push(buffer.trim());
            buffer = '';
          }
          blocks.push(...splitOversizedBlock(line, maxChars));
          continue;
        }
        if (buffer && buffer.length + 1 + line.length > maxChars) {
          blocks.push(buffer.trim());
          buffer = line;
        } else {
          buffer = buffer ? `${buffer}\n${line}` : line;
        }
      }
      if (buffer.trim()) {
        blocks.push(buffer.trim());
      }
    }
  }

  return blocks;
}

function computeSafeOverlap(chunkText, overlapChars) {
  if (!chunkText || overlapChars <= 0) {
    return '';
  }
  if (chunkText.length <= overlapChars) {
    return chunkText;
  }

  const tail = chunkText.slice(-overlapChars);
  const wordBoundary = tail.search(/\s+/);
  if (wordBoundary > 0 && wordBoundary < tail.length - 1) {
    return tail.slice(wordBoundary + 1).trim();
  }
  return tail.trim();
}

function detectRoundHeading(block) {
  const firstLine = block.split('\n')[0]?.trim() || '';
  if (firstLine && firstLine.length <= 100 && ROUND_HEADING_REGEX.test(firstLine)) {
    return firstLine;
  }
  return null;
}

/**
 * Chunks sanitized PDF pages into ~800-1200 character paragraph-aware segments
 * while respecting page boundaries and attaching sanitized metadata only.
 */
export function chunkSanitizedPages(
  pages = [],
  metadata = {},
  {
    minChars = DEFAULT_MIN_CHUNK_CHARS,
    maxChars = DEFAULT_MAX_CHUNK_CHARS,
    overlapChars = DEFAULT_OVERLAP_CHARS,
  } = {}
) {
  const chunks = [];
  let chunkIndex = 0;
  let activeRoundHeading = null;

  const safeCompanyId = metadata.companyId ? String(metadata.companyId) : '';
  const safeCompanyName = sanitizeText(String(metadata.companyName || 'Unknown Company')).sanitizedText.trim();
  const safeExperienceId = metadata.experienceId ? String(metadata.experienceId) : '';
  const safeYear = typeof metadata.year === 'number' ? metadata.year : null;
  const safeRole = metadata.role ? sanitizeText(String(metadata.role)).sanitizedText.trim() : '';

  for (const page of pages) {
    const pageText = (page?.text || '').trim();
    if (!pageText) {
      continue;
    }

    const pageNumber = page.pageNumber;
    const blocks = splitPageIntoBlocks(pageText, maxChars);

    let currentBlocks = [];
    let currentLength = 0;
    let pendingOverlap = '';

    const flushChunk = () => {
      const body = currentBlocks.join('\n\n').trim();
      if (!body) {
        currentBlocks = [];
        currentLength = 0;
        return;
      }

      const fullText = pendingOverlap ? `${pendingOverlap}\n\n${body}`.trim() : body;
      chunks.push({
        companyId: safeCompanyId,
        companyName: safeCompanyName,
        experienceId: safeExperienceId,
        chunkIndex,
        pageNumber,
        year: safeYear,
        role: safeRole,
        text: fullText,
      });

      chunkIndex += 1;
      pendingOverlap = computeSafeOverlap(body, overlapChars);
      currentBlocks = [];
      currentLength = 0;
    };

    for (const block of blocks) {
      const detectedHeading = detectRoundHeading(block);
      if (detectedHeading) {
        // Start a fresh chunk at a new round boundary if current chunk already meets minChars
        if (currentLength >= minChars) {
          flushChunk();
        }
        activeRoundHeading = detectedHeading;
      } else if (
        currentBlocks.length === 0 &&
        activeRoundHeading &&
        !block.includes(activeRoundHeading) &&
        !pendingOverlap.includes(activeRoundHeading)
      ) {
        // Carry round context onto a continuation chunk if room permits
        const contextLine = `[Section: ${activeRoundHeading}]`;
        if (contextLine.length + 2 + block.length <= maxChars) {
          currentBlocks.push(contextLine);
          currentLength += contextLine.length;
        }
      }

      const overlapCost = currentBlocks.length === 0 && pendingOverlap ? pendingOverlap.length + 2 : 0;
      const additionLength = currentBlocks.length > 0 ? block.length + 2 : block.length;

      if (currentBlocks.length > 0 && overlapCost + currentLength + additionLength > maxChars) {
        flushChunk();
      }

      currentBlocks.push(block);
      currentLength += currentBlocks.length > 1 ? block.length + 2 : block.length;

      if (currentLength >= minChars && currentLength >= maxChars - 150) {
        flushChunk();
      }
    }

    if (currentBlocks.length > 0) {
      flushChunk();
    }
  }

  return chunks;
}

/**
 * Full Phase 2 pipeline for a single Experience + Company:
 * extract -> sanitize -> paragraph-aware chunking with safe metadata.
 */
export async function processExperienceKnowledge(experience, company = null) {
  const extraction = await extractExperiencePdf(experience);

  if (!extraction.success) {
    return {
      success: false,
      status: extraction.status,
      error: extraction.error,
      pageCount: extraction.pageCount || 0,
      extractedCharCount: extraction.extractedCharCount || 0,
      sourceType: extraction.sourceType || 'unknown',
      sanitization: null,
      chunks: [],
    };
  }

  const sanitization = sanitizePages(extraction.pages);
  const chunks = chunkSanitizedPages(sanitization.pages, {
    companyId: company?._id || experience.company?._id || experience.company,
    companyName: company?.name || experience.company?.name || 'Unknown Company',
    experienceId: experience._id,
    year: experience.year,
    role: experience.role,
  });

  return {
    success: true,
    status: 'SUCCESS',
    pageCount: extraction.pageCount,
    extractedCharCount: extraction.extractedCharCount,
    sourceType: extraction.sourceType,
    sanitization: {
      totalRedactions: sanitization.totalRedactions,
      redactionCounts: sanitization.redactionCounts,
      needsReview: sanitization.needsReview,
      reviewFlags: sanitization.reviewFlags,
      disclaimer: sanitization.disclaimer,
    },
    chunks,
  };
}
