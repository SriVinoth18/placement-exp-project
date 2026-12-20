const SANITIZATION_DISCLAIMER =
  'Regex-based sanitization reduces identifiable personal data but does not guarantee complete anonymization.';

const PERSONAL_URL_REGEX =
  /\bhttps?:\/\/(?:www\.)?(?:linkedin\.com\/in\/|github\.com\/|instagram\.com\/|twitter\.com\/|x\.com\/|facebook\.com\/|leetcode\.com\/u\/|leetcode\.com\/|hackerrank\.com\/|codeforces\.com\/profile\/|codechef\.com\/users\/|medium\.com\/@)[^\s)>\]]+/gi;

const CONTACT_URI_REGEX = /\b(?:mailto|tel):[^\s)>\]]+/gi;

const EMAIL_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

// Matches labelled student name fields without removing company/round labels
const LABELLED_NAME_REGEX =
  /(^|\n)([ \t]*(?:Student\s+Name|Candidate\s+Name|Applicant\s+Name|Full\s+Name|Name|Author|Submitted\s+by|Shared\s+by|Prepared\s+by|Written\s+by)[ \t]*[:\-][ \t]*)([^\n|;,]+)/gi;

// Matches labelled registration, roll, USN, PRN, enrollment, or student IDs
const LABELLED_ID_REGEX =
  /\b((?:Roll\s*(?:No\.?|Number)|Reg(?:istration)?\s*(?:No\.?|Number)|Enrollment\s*(?:No\.?|Number)|Student\s*ID|College\s*ID|Hall\s*Ticket(?:\s*No\.?)?|USN|PRN)[ \t]*[:\-]?[ \t]*)([A-Z0-9][A-Z0-9\-\/]{3,20})\b/gi;

// Matches common college roll-number formats such as 21BCE1234 or 20CS045
const STRUCTURED_ROLL_REGEX = /\b(?:1[5-9]|2[0-9])[A-Z]{2,5}\d{3,5}\b/g;

// Matches labelled personal contact fields
const LABELLED_CONTACT_REGEX =
  /(^|\n)([ \t]*(?:Phone|Mobile|Mob\.?|Contact(?:\s*(?:No\.?|Number|Details))?|WhatsApp|LinkedIn|GitHub|Personal\s+Email|Address)[ \t]*[:\-][ \t]*)([^\n]+)/gi;

// Matches labelled phone numbers or standard 10-digit Indian/international mobile numbers
const LABELLED_PHONE_REGEX =
  /\b((?:Phone|Mobile|Mob\.?|Contact|WhatsApp|Tel|Call)[ \t]*[:\-][ \t]*)(\+?[\d][\d\s().\-]{6,16}\d)\b/gi;

const STANDALONE_MOBILE_REGEX =
  /(?<![\d₹$,.])(?:\+91[\s.\-]?|0)?[6-9]\d{4}[\s.\-]?\d{5}(?![\d])/g;

const INTL_FORMATTED_PHONE_REGEX =
  /(?<![\d₹$,.])\+\d{1,3}[\s.\-]?\(?\d{3}\)?[\s.\-]?\d{3}[\s.\-]?\d{4}(?![\d])/g;

// Conservative patterns that flag uncertain personal identifiers for human review
const REVIEW_PATTERNS = [
  {
    type: 'SELF_INTRODUCTION_PHRASE',
    regex: /\b(?:my name is|i am)\s+[A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{1,})?/g,
  },
  {
    type: 'SOCIAL_HANDLE',
    regex: /(?:^|\s)@[A-Za-z][A-Za-z0-9_]{2,}/g,
  },
  {
    type: 'INTERVIEWER_OR_PERSON_LABEL',
    regex: /\b(?:Interviewer|Mentor|HR\s+Name|Friend)\s*[:\-]\s*[A-Z][a-z]+/g,
  },
];

function applyRegex(text, regex, replacement) {
  let count = 0;
  const updated = text.replace(regex, (...args) => {
    count += 1;
    return typeof replacement === 'function' ? replacement(...args) : replacement;
  });
  return { updated, count };
}

function detectReviewFlags(text) {
  const flags = [];
  for (const rule of REVIEW_PATTERNS) {
    const matches = text.match(rule.regex);
    if (matches && matches.length > 0) {
      flags.push({
        type: rule.type,
        count: matches.length,
      });
    }
  }
  return flags;
}

/**
 * Conservatively redacts personal identifiers while preserving technical,
 * recruitment, salary, duration, and coding constraint details.
 */
export function sanitizeText(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return {
      sanitizedText: typeof rawText === 'string' ? rawText : '',
      redactionCounts: {
        names: 0,
        emails: 0,
        phones: 0,
        ids: 0,
        urls: 0,
        contacts: 0,
      },
      totalRedactions: 0,
      needsReview: false,
      reviewFlags: [],
      disclaimer: SANITIZATION_DISCLAIMER,
    };
  }

  let text = rawText;
  const counts = {
    names: 0,
    emails: 0,
    phones: 0,
    ids: 0,
    urls: 0,
    contacts: 0,
  };

  // 1. Personal profile URLs and mailto/tel links
  let res = applyRegex(text, PERSONAL_URL_REGEX, '[REDACTED_URL]');
  text = res.updated;
  counts.urls += res.count;

  res = applyRegex(text, CONTACT_URI_REGEX, '[REDACTED_CONTACT]');
  text = res.updated;
  counts.contacts += res.count;

  // 2. Email addresses
  res = applyRegex(text, EMAIL_REGEX, '[REDACTED_EMAIL]');
  text = res.updated;
  counts.emails += res.count;

  // 3. Labelled student names
  res = applyRegex(
    text,
    LABELLED_NAME_REGEX,
    (_match, leading, label) => `${leading}${label}[REDACTED_NAME]`
  );
  text = res.updated;
  counts.names += res.count;

  // 4. Labelled registration/roll numbers and structured roll codes
  res = applyRegex(
    text,
    LABELLED_ID_REGEX,
    (_match, label) => `${label}[REDACTED_ID]`
  );
  text = res.updated;
  counts.ids += res.count;

  res = applyRegex(text, STRUCTURED_ROLL_REGEX, '[REDACTED_ID]');
  text = res.updated;
  counts.ids += res.count;

  // 5. Labelled phone numbers and standalone mobile numbers
  res = applyRegex(
    text,
    LABELLED_PHONE_REGEX,
    (_match, label) => `${label}[REDACTED_PHONE]`
  );
  text = res.updated;
  counts.phones += res.count;

  res = applyRegex(text, INTL_FORMATTED_PHONE_REGEX, '[REDACTED_PHONE]');
  text = res.updated;
  counts.phones += res.count;

  res = applyRegex(text, STANDALONE_MOBILE_REGEX, '[REDACTED_PHONE]');
  text = res.updated;
  counts.phones += res.count;

  // 6. Remaining labelled personal contact lines (e.g., Address, LinkedIn, GitHub)
  res = applyRegex(
    text,
    LABELLED_CONTACT_REGEX,
    (match, leading, label, value) => {
      if (value.includes('[REDACTED_')) {
        return match;
      }
      return `${leading}${label}[REDACTED_CONTACT]`;
    }
  );
  text = res.updated;
  counts.contacts += res.count;

  const reviewFlags = detectReviewFlags(text);
  const totalRedactions = Object.values(counts).reduce((sum, n) => sum + n, 0);

  return {
    sanitizedText: text,
    redactionCounts: counts,
    totalRedactions,
    needsReview: reviewFlags.length > 0,
    reviewFlags,
    disclaimer: SANITIZATION_DISCLAIMER,
  };
}

/**
 * Sanitizes an array of extracted PDF page objects ({ pageNumber, text }).
 */
export function sanitizePages(pages = []) {
  const aggregateCounts = {
    names: 0,
    emails: 0,
    phones: 0,
    ids: 0,
    urls: 0,
    contacts: 0,
  };
  const aggregateFlags = [];
  const sanitizedPages = [];

  for (const page of pages) {
    const result = sanitizeText(page.text || '');
    for (const key of Object.keys(aggregateCounts)) {
      aggregateCounts[key] += result.redactionCounts[key] || 0;
    }
    for (const flag of result.reviewFlags) {
      aggregateFlags.push({
        pageNumber: page.pageNumber,
        ...flag,
      });
    }
    sanitizedPages.push({
      pageNumber: page.pageNumber,
      text: result.sanitizedText,
    });
  }

  const totalRedactions = Object.values(aggregateCounts).reduce((sum, n) => sum + n, 0);

  return {
    pages: sanitizedPages,
    redactionCounts: aggregateCounts,
    totalRedactions,
    needsReview: aggregateFlags.length > 0,
    reviewFlags: aggregateFlags,
    disclaimer: SANITIZATION_DISCLAIMER,
  };
}
