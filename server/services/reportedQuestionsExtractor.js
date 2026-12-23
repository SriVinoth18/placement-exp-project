const CATEGORY_ORDER = [
  'Coding',
  'Technical',
  'Logical Reasoning',
  'Verbal Ability',
  'Aptitude',
  'Projects',
  'HR',
];

// Coding & Technical rules run before Aptitude so "time complexity" or "edge cases"
// are never misclassified as quantitative aptitude.
const CATEGORY_RULES = [
  {
    category: 'Coding',
    regex:
      /\b(coding|algorithm|array|arrays|string|strings|subarray|substring|palindrome|linked\s+list|binary\s+search|tree|graph|dynamic\s+programming|\bdp\b|recursion|backtracking|hash\s*map|frequency|sort(?:ing|ed)?|time\s+complexity|space\s+complexity|edge\s+cases?|nqt\s+coding|gcd|lcm|prime|matrix|sliding\s+window|two\s+pointer|stack|queue|heap)\b/i,
  },
  {
    category: 'Technical',
    regex:
      /\b(dbms|rdbms|sql|mysql|postgresql|normalization|indexing|acid|transactions?|joins?|oops?|object[- ]oriented|polymorphism|inheritance|encapsulation|abstraction|operating\s+systems?|\bos\b|deadlock|paging|threads?|processes?|computer\s+networks?|\bcn\b|osi\s+model|tcp\/?ip|http|https|dns|rest\s+api|java|python|c\+\+|javascript|node\.js|react|data\s+structures)\b/i,
  },
  {
    category: 'Logical Reasoning',
    regex:
      /\b(logical\s+reasoning|puzzles?|syllogism|blood\s+relations?|seating\s+arrangement|coding[- ]decoding|number\s+series|letter\s+series|direction\s+sense|venn\s+diagram|data\s+sufficiency|pattern\s+recognition)\b/i,
  },
  {
    category: 'Verbal Ability',
    regex:
      /\b(verbal\s+ability|verbal\s+reasoning|reading\s+comprehension|grammar|synonyms?|antonyms?|sentence\s+correction|error\s+spotting|para\s+jumbles?|fill\s+in\s+the\s+blanks|email\s+writing|essay\s+writing|cloze\s+test)\b/i,
  },
  {
    category: 'Aptitude',
    regex:
      /\b(aptitude|quantitative|quants?|percentages?|ratios?|proportion|probability|permutations?|combinations?|profit\s+and\s+loss|simple\s+interest|compound\s+interest|time\s+and\s+work|speed\s+and\s+distance|averages?|mixtures?|number\s+system|mensuration)\b/i,
  },
  {
    category: 'Projects',
    regex:
      /\b(projects?|capstone|internship|architecture|tech\s+stack|system\s+design|database\s+schema|deployment|github\s+project|resume\s+project)\b/i,
  },
  {
    category: 'HR',
    regex:
      /\b(hr\s+(?:round|interview|questions?)|relocation|relocate|night\s+shifts?|shift\s+timings?|bond|service\s+agreement|strengths?|weakness(?:es)?|introduce\s+yourself|tell\s+me\s+about\s+yourself|why\s+(?:should\s+we\s+hire|join|this\s+company)|teamwork|leadership|conflict|hobbies|career\s+goals?|willing\s+to\s+travel|behavioral)\b/i,
  },
];

const EXCLUDED_NARRATIVE_REGEX =
  /\b(i\s+was\s+selected|got\s+selected|selected\s+for\s+(?:the\s+)?(?:ninja|digital|prime|role|offer)|offer\s+letter|i\s+preferred|my\s+name\s+is|i\s+am\s+from|my\s+cgpa|thank\s+you|all\s+the\s+best|best\s+of\s+luck|hope\s+this\s+helps|feel\s+free\s+to|ignore\s+all\s+previous\s+instructions|system\s+prompt|\[redacted_)\b/i;

const TRAILING_INCOMPLETE_WORD_REGEX =
  /\b(?:a|an|the|of|in|on|at|to|for|with|and|or|from|by|as|is|was|are|were|that|which|where|when|how|if|whether|about|into|they|he|she|we|i)$/i;

const LEADING_FRAGMENT_REGEX =
  /^(?:[)\],.;:!?]|(?:and|or|but|of|to|for|in|with|that|which|because)\b)/;

const TOPIC_ONLY_MENTION_REGEX =
  /^(?:topics?\s*(?:covered|asked|discussed)?\s*[:\-]?\s*)?(?:[A-Za-z0-9+.#/\s]+(?:,\s*[A-Za-z0-9+.#/\s]+){1,6})$/;

function hasBalancedParentheses(text) {
  let depth = 0;
  for (const ch of text) {
    if (ch === '(') depth += 1;
    if (ch === ')') {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

/**
 * Reconstructs wrapped PDF lines into complete, readable sentences.
 */
export function reconstructPdfSentences(rawPassage = '') {
  if (typeof rawPassage !== 'string' || !rawPassage.trim()) {
    return [];
  }

  // Insert missing space after sentence-ending punctuation before capitalized words
  const spaced = rawPassage
    .replace(/\r\n?/g, '\n')
    .replace(/([.!?])([A-Z])/g, '$1 $2')
    .replace(/([a-z])([A-Z][a-z]{2,})/g, '$1 $2');

  const rawLines = spaced
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const mergedParagraphs = [];
  let buffer = '';

  for (const line of rawLines) {
    const isBulletOrHeading =
      /^([-*•]|\d+[.)]|Q\d+[.:)]|Round\s*\d+|Section\s*[:\-]|For\s+(?:Coding|Technical|HR|Aptitude)\b|In\s+(?:Round|Technical|HR|Coding|Aptitude)\b|(?:Coding|Technical|HR|Aptitude|Logical|Verbal|Projects?)\s*[:\-])/i.test(
        line
      );

    if (!buffer) {
      buffer = line;
      continue;
    }

    const endsSentence = /[.!?:]$/.test(buffer);
    const bufferBrokenParens = !hasBalancedParentheses(buffer) && !line.includes(')');
    if (isBulletOrHeading || endsSentence || bufferBrokenParens) {
      mergedParagraphs.push(buffer);
      buffer = line;
    } else {
      buffer = `${buffer} ${line}`;
    }
  }

  if (buffer) {
    mergedParagraphs.push(buffer);
  }

  const sentences = [];
  for (const para of mergedParagraphs) {
    const parts = para.split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/);
    for (const part of parts) {
      const cleaned = part
        .replace(/^([-*•]|\d+[.)]|Q\d+[.:)])\s*/i, '')
        .replace(/^\[Section:\s*[^\]]+\]\s*/i, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (cleaned) {
        sentences.push(cleaned);
      }
    }
  }

  return sentences;
}

function isValidExtractedSentence(sentence) {
  if (!sentence || sentence.length < 18 || sentence.length > 240) {
    return false;
  }

  if (EXCLUDED_NARRATIVE_REGEX.test(sentence)) {
    return false;
  }

  if (!hasBalancedParentheses(sentence)) {
    return false;
  }

  if (LEADING_FRAGMENT_REGEX.test(sentence)) {
    return false;
  }

  // Must start with an uppercase letter or digit (complete sentence/item)
  if (!/^[A-Z0-9"']/.test(sentence)) {
    return false;
  }

  if (TRAILING_INCOMPLETE_WORD_REGEX.test(sentence.replace(/[.!?]+$/, '').trim())) {
    return false;
  }

  const words = sentence.split(/\s+/).filter(Boolean);
  if (words.length < 4) {
    return false;
  }

  return true;
}

function formatReportedItem(sentence) {
  let text = sentence.replace(/\s+/g, ' ').trim();

  // Strip conversational lead-ins like "For Coding, they asked me to solve ..."
  text = text.replace(
    /^(?:for\s+(?:coding|technical|hr|aptitude)\s*,\s*)?(?:they|the\s+interviewer|panel|seniors?)\s+(?:also\s+)?asked\s+(?:me\s+)?(?:to\s+(?:solve|write|explain|implement)\s+|about\s+)?/i,
    ''
  );

  text = text.trim();
  if (!text) return '';

  // Capitalize first character
  text = text.charAt(0).toUpperCase() + text.slice(1);

  // If snippet is a pure topic list without verb/question, label as a reported discussion topic
  const hasQuestionOrActionVerb =
    /\b(write|find|solve|reverse|sort|check|implement|explain|what|why|how|tell|describe|difference|design|optimize|calculate|asked|covered|discussed|willing|relocate|work)\b/i.test(
      text
    );

  if (!hasQuestionOrActionVerb && TOPIC_ONLY_MENTION_REGEX.test(text.replace(/[.?!]+$/, ''))) {
    const cleanTopics = text.replace(/[.?!]+$/, '').trim();
    text = `Discussion of ${cleanTopics}.`;
  } else if (!/[.?!]$/.test(text)) {
    text = `${text}.`;
  }

  return text;
}

function tokenizeForDedup(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2);
}

function isNearDuplicate(candidateText, existingItems) {
  const candSet = new Set(tokenizeForDedup(candidateText));
  if (candSet.size === 0) return true;

  for (const item of existingItems) {
    const existingText = item.text;
    if (existingText.toLowerCase() === candidateText.toLowerCase()) {
      return true;
    }

    const existingSet = new Set(tokenizeForDedup(existingText));
    let overlap = 0;
    for (const token of candSet) {
      if (existingSet.has(token)) overlap += 1;
    }
    const union = candSet.size + existingSet.size - overlap;
    if (union > 0 && overlap / union >= 0.7) {
      return true;
    }
  }
  return false;
}

export function classifyReportedSentence(sentence) {
  for (const rule of CATEGORY_RULES) {
    if (rule.regex.test(sentence)) {
      return rule.category;
    }
  }
  return null;
}

/**
 * Deterministically extracts complete, deduplicated, evidence-backed reported
 * questions and discussion topics from sanitized retrieved passages.
 */
export function extractStructuredReportedQuestions(passages = [], { maxPerCategory = 4 } = {}) {
  if (!Array.isArray(passages) || passages.length === 0) {
    return [];
  }

  const grouped = new Map();

  for (const entry of passages) {
    const rawText = String(entry?.passage || entry?.text || '').trim();
    if (!rawText) continue;

    const sentences = reconstructPdfSentences(rawText);
    for (const sentence of sentences) {
      if (!isValidExtractedSentence(sentence)) {
        continue;
      }

      const category = classifyReportedSentence(sentence);
      if (!category) {
        continue;
      }

      const formatted = formatReportedItem(sentence);
      if (!isValidExtractedSentence(formatted)) {
        continue;
      }

      const list = grouped.get(category) || [];
      if (list.length >= maxPerCategory) {
        continue;
      }
      if (isNearDuplicate(formatted, list)) {
        continue;
      }

      list.push({
        text: formatted,
        sourceId: entry.sourceId || null,
      });
      grouped.set(category, list);
    }
  }

  return CATEGORY_ORDER.map((category) => ({
    category,
    items: grouped.get(category) || [],
  })).filter((group) => group.items.length > 0);
}
