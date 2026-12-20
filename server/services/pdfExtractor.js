import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PDFParse,
  PasswordException,
  InvalidPDFException,
  FormatError,
} from 'pdf-parse';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const UPLOADS_DIR = path.resolve(__dirname, '..', 'uploads');

const MAX_PDF_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB limit matching upload cap
const DOWNLOAD_TIMEOUT_MS = 20000;
const MIN_EXTRACTABLE_CHARS = 50;
const MAX_REDIRECT_HOPS = 2;

export class PdfExtractionError extends Error {
  constructor(message, { code = 'PDF_EXTRACTION_ERROR', status = 'FAILED' } = {}) {
    super(message);
    this.name = 'PdfExtractionError';
    this.code = code;
    this.status = status;
  }
}

/**
 * Validates that a remote PDF URL is an HTTPS Cloudinary delivery URL
 * belonging to the configured Cloudinary account.
 */
export function isTrustedCloudinaryUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return false;
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') {
    return false;
  }

  if (parsed.hostname.toLowerCase() !== 'res.cloudinary.com') {
    return false;
  }

  if (parsed.username || parsed.password) {
    return false;
  }

  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  if (cloudName) {
    const expectedPrefix = `/${cloudName}/`;
    if (!parsed.pathname.startsWith(expectedPrefix)) {
      return false;
    }
  }

  return true;
}

/**
 * Resolves and validates a legacy local PDF path within server/uploads.
 * Prevents path traversal outside UPLOADS_DIR.
 */
export function resolveSafeLocalPdfPath(pdfUrl) {
  if (typeof pdfUrl !== 'string' || !pdfUrl.trim() || pdfUrl.includes('\0')) {
    return null;
  }

  let candidate = pdfUrl.trim();
  if (/^https?:\/\//i.test(candidate)) {
    try {
      const parsed = new URL(candidate);
      if (!parsed.pathname.startsWith('/uploads/')) {
        return null;
      }
      candidate = parsed.pathname;
    } catch {
      return null;
    }
  }

  if (!candidate.startsWith('/uploads/') && !candidate.startsWith('uploads/')) {
    return null;
  }

  const relativePath = candidate.replace(/^\/?uploads\//i, '');
  if (
    !relativePath ||
    relativePath.includes('..') ||
    relativePath.includes('\\') ||
    !relativePath.toLowerCase().endsWith('.pdf')
  ) {
    return null;
  }

  const resolved = path.resolve(UPLOADS_DIR, relativePath);
  if (!resolved.startsWith(`${UPLOADS_DIR}${path.sep}`)) {
    return null;
  }

  return resolved;
}

function validatePdfSignature(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 5) {
    return false;
  }
  const headerSlice = buffer.subarray(0, 64).toString('latin1');
  return headerSlice.includes('%PDF-');
}

async function fetchTrustedCloudinaryPdfBuffer(initialUrl) {
  let currentUrl = initialUrl;
  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);

  try {
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      if (!isTrustedCloudinaryUrl(currentUrl)) {
        throw new PdfExtractionError('Untrusted PDF asset URL rejected.', {
          code: 'UNTRUSTED_URL',
          status: 'FAILED',
        });
      }

      const response = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location || hop === MAX_REDIRECT_HOPS) {
          throw new PdfExtractionError('Blocked unsafe or excessive PDF redirect.', {
            code: 'UNSAFE_REDIRECT',
            status: 'FAILED',
          });
        }
        const resolvedRedirect = new URL(location, currentUrl).toString();
        if (!isTrustedCloudinaryUrl(resolvedRedirect)) {
          throw new PdfExtractionError('Redirect target is outside trusted Cloudinary host.', {
            code: 'UNSAFE_REDIRECT',
            status: 'FAILED',
          });
        }
        currentUrl = resolvedRedirect;
        continue;
      }

      if (!response.ok) {
        throw new PdfExtractionError(`Failed to retrieve PDF (HTTP ${response.status}).`, {
          code: 'PDF_FETCH_FAILED',
          status: 'FAILED',
        });
      }

      const contentLengthHeader = response.headers.get('content-length');
      if (contentLengthHeader) {
        const declaredSize = Number(contentLengthHeader);
        if (Number.isFinite(declaredSize) && declaredSize > MAX_PDF_SIZE_BYTES) {
          throw new PdfExtractionError('PDF exceeds maximum allowed size limit.', {
            code: 'PDF_TOO_LARGE',
            status: 'FAILED',
          });
        }
      }

      if (!response.body) {
        const arrayBuf = await response.arrayBuffer();
        const buf = Buffer.from(arrayBuf);
        if (buf.length > MAX_PDF_SIZE_BYTES) {
          throw new PdfExtractionError('PDF exceeds maximum allowed size limit.', {
            code: 'PDF_TOO_LARGE',
            status: 'FAILED',
          });
        }
        return buf;
      }

      const chunks = [];
      let totalBytes = 0;
      for await (const chunk of response.body) {
        totalBytes += chunk.byteLength;
        if (totalBytes > MAX_PDF_SIZE_BYTES) {
          controller.abort();
          throw new PdfExtractionError('PDF exceeds maximum allowed size limit.', {
            code: 'PDF_TOO_LARGE',
            status: 'FAILED',
          });
        }
        chunks.push(chunk);
      }

      return Buffer.concat(chunks, totalBytes);
    }

    throw new PdfExtractionError('Exceeded maximum PDF redirect limit.', {
      code: 'UNSAFE_REDIRECT',
      status: 'FAILED',
    });
  } catch (err) {
    if (err instanceof PdfExtractionError) {
      throw err;
    }
    if (err?.name === 'AbortError') {
      throw new PdfExtractionError('Timed out while retrieving PDF.', {
        code: 'PDF_FETCH_TIMEOUT',
        status: 'FAILED',
      });
    }
    throw new PdfExtractionError('Network error while retrieving PDF.', {
      code: 'PDF_FETCH_FAILED',
      status: 'FAILED',
    });
  } finally {
    clearTimeout(timeoutHandle);
  }
}

async function readLocalPdfBuffer(localPath) {
  const stat = await fs.stat(localPath);
  if (!stat.isFile()) {
    throw new PdfExtractionError('Local PDF path is not a regular file.', {
      code: 'PDF_NOT_FOUND',
      status: 'FAILED',
    });
  }
  if (stat.size > MAX_PDF_SIZE_BYTES) {
    throw new PdfExtractionError('Local PDF exceeds maximum allowed size limit.', {
      code: 'PDF_TOO_LARGE',
      status: 'FAILED',
    });
  }
  return fs.readFile(localPath);
}

/**
 * Loads an Experience PDF into memory from trusted Cloudinary URL or legacy local uploads.
 */
export async function loadPdfBufferFromExperience(experience) {
  if (!experience) {
    throw new PdfExtractionError('Experience record is required.', {
      code: 'INVALID_EXPERIENCE',
      status: 'FAILED',
    });
  }

  const remoteCandidate = experience.cloudinaryUrl || experience.pdfUrl;
  if (remoteCandidate && /^https?:\/\//i.test(remoteCandidate)) {
    const localFromUrl = resolveSafeLocalPdfPath(remoteCandidate);
    if (localFromUrl && !experience.cloudinaryUrl) {
      const buffer = await readLocalPdfBuffer(localFromUrl);
      if (!validatePdfSignature(buffer)) {
        throw new PdfExtractionError('Invalid PDF file signature.', {
          code: 'INVALID_PDF_SIGNATURE',
          status: 'CORRUPTED_PDF',
        });
      }
      return { buffer, sourceType: 'local' };
    }

    if (!isTrustedCloudinaryUrl(remoteCandidate)) {
      throw new PdfExtractionError('PDF URL is not a trusted Cloudinary asset URL.', {
        code: 'UNTRUSTED_URL',
        status: 'FAILED',
      });
    }

    const buffer = await fetchTrustedCloudinaryPdfBuffer(remoteCandidate);
    if (!validatePdfSignature(buffer)) {
      throw new PdfExtractionError('Retrieved file is not a valid PDF.', {
        code: 'INVALID_PDF_SIGNATURE',
        status: 'CORRUPTED_PDF',
      });
    }
    return { buffer, sourceType: 'cloudinary' };
  }

  const localPath = resolveSafeLocalPdfPath(experience.pdfUrl);
  if (localPath) {
    const buffer = await readLocalPdfBuffer(localPath);
    if (!validatePdfSignature(buffer)) {
      throw new PdfExtractionError('Invalid PDF file signature.', {
        code: 'INVALID_PDF_SIGNATURE',
        status: 'CORRUPTED_PDF',
      });
    }
    return { buffer, sourceType: 'local' };
  }

  throw new PdfExtractionError('No valid PDF source found on experience record.', {
    code: 'PDF_SOURCE_MISSING',
    status: 'FAILED',
  });
}

/**
 * Normalizes whitespace per page while preserving section headings and paragraph breaks.
 */
export function normalizePageText(rawText) {
  if (typeof rawText !== 'string' || !rawText) {
    return '';
  }

  const normalizedLines = rawText
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim());

  const collapsed = [];
  let blankRun = 0;

  for (const line of normalizedLines) {
    if (!line) {
      blankRun += 1;
      if (blankRun <= 1 && collapsed.length > 0) {
        collapsed.push('');
      }
    } else {
      blankRun = 0;
      collapsed.push(line);
    }
  }

  while (collapsed.length > 0 && collapsed[collapsed.length - 1] === '') {
    collapsed.pop();
  }

  return collapsed.join('\n').trim();
}

/**
 * Extracts normalized page-by-page text from an in-memory PDF buffer.
 */
export async function extractTextFromPdfBuffer(buffer) {
  if (!validatePdfSignature(buffer)) {
    return {
      success: false,
      status: 'CORRUPTED_PDF',
      pageCount: 0,
      pages: [],
      extractedCharCount: 0,
      error: 'Invalid or corrupted PDF header signature.',
    };
  }

  let parser = null;
  try {
    parser = new PDFParse({ data: new Uint8Array(buffer) });
    const result = await parser.getText({ pageJoiner: '' });

    const pages = (result?.pages || []).map((page, idx) => ({
      pageNumber: typeof page.num === 'number' ? page.num : idx + 1,
      text: normalizePageText(page.text || ''),
    }));

    const pageCount = result?.total || pages.length;
    const nonWhitespaceChars = pages.reduce(
      (sum, p) => sum + p.text.replace(/\s+/g, '').length,
      0
    );
    const extractedCharCount = pages.reduce((sum, p) => sum + p.text.length, 0);

    if (pageCount > 0 && nonWhitespaceChars < MIN_EXTRACTABLE_CHARS) {
      return {
        success: false,
        status: 'OCR_REQUIRED',
        pageCount,
        pages,
        extractedCharCount,
        error: 'PDF appears to be scanned or has insufficient extractable text.',
      };
    }

    return {
      success: true,
      status: 'SUCCESS',
      pageCount,
      pages,
      extractedCharCount,
    };
  } catch (err) {
    const errName = err?.name || '';
    const errMessage = String(err?.message || '').toLowerCase();

    if (
      err instanceof PasswordException ||
      errName === 'PasswordException' ||
      errMessage.includes('password')
    ) {
      return {
        success: false,
        status: 'PASSWORD_PROTECTED',
        pageCount: 0,
        pages: [],
        extractedCharCount: 0,
        error: 'PDF is password-protected and cannot be extracted.',
      };
    }

    if (
      err instanceof InvalidPDFException ||
      err instanceof FormatError ||
      errName === 'InvalidPDFException' ||
      errName === 'FormatError' ||
      errMessage.includes('invalid pdf') ||
      errMessage.includes('corrupt')
    ) {
      return {
        success: false,
        status: 'CORRUPTED_PDF',
        pageCount: 0,
        pages: [],
        extractedCharCount: 0,
        error: 'PDF structure is corrupted or invalid.',
      };
    }

    return {
      success: false,
      status: 'EXTRACTION_FAILED',
      pageCount: 0,
      pages: [],
      extractedCharCount: 0,
      error: 'Failed to parse PDF document.',
    };
  } finally {
    if (parser) {
      try {
        await parser.destroy();
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}

/**
 * Retrieves and extracts page-by-page text for a given Experience document.
 */
export async function extractExperiencePdf(experience) {
  const { buffer, sourceType } = await loadPdfBufferFromExperience(experience);
  const extraction = await extractTextFromPdfBuffer(buffer);
  return {
    ...extraction,
    sourceType,
  };
}
