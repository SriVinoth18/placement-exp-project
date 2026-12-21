import mongoose from 'mongoose';
import Company from '../models/Company.js';
import Experience from '../models/Experience.js';
import { knowledgeCache as defaultKnowledgeCache } from './knowledgeCache.js';

// Maintainable topic dictionary with strict word/symbol boundary regexes
export const TOPIC_DICTIONARY = [
  {
    topic: 'Java',
    patterns: [/(?<![a-z0-9])java(?!script)(?![a-z0-9])/i],
  },
  {
    topic: 'Python',
    patterns: [/(?<![a-z0-9])python(?![a-z0-9])/i],
  },
  {
    topic: 'C++',
    patterns: [/(?<![a-z0-9])c\+\+(?![a-z0-9+])/i, /\bcpp\b/i],
  },
  {
    topic: 'SQL',
    patterns: [
      /(?<!no)(?<![a-z0-9])sql(?![a-z0-9])/i,
      /\bmysql\b/i,
      /\bpostgresql\b/i,
      /\bsqlite\b/i,
    ],
  },
  {
    topic: 'DBMS',
    patterns: [/\bdbms\b/i, /\brdbms\b/i, /\bdatabase management systems?\b/i],
  },
  {
    topic: 'OOPS',
    patterns: [/\boops?\b/i, /\bobject[- ]oriented programming\b/i],
  },
  {
    topic: 'Operating Systems',
    patterns: [/\boperating systems?\b/i, /(?<![a-z0-9])OS(?![a-z0-9])/],
  },
  {
    topic: 'Computer Networks',
    patterns: [/\bcomputer networks?\b/i, /\bnetworking\b/i, /(?<![a-z0-9])CN(?![a-z0-9])/],
  },
  {
    topic: 'Data Structures',
    patterns: [/\bdata structures?\b/i, /(?<![a-z0-9])DSA(?![a-z0-9])/],
  },
  {
    topic: 'Algorithms',
    patterns: [/\balgorithms?\b/i, /(?<![a-z0-9])DSA(?![a-z0-9])/],
  },
  {
    topic: 'Arrays',
    patterns: [/\barrays?\b/i],
  },
  {
    topic: 'Strings',
    patterns: [/\bstrings?\b/i],
  },
  {
    topic: 'Aptitude',
    patterns: [/\baptitude\b/i, /\bquantitative aptitude\b/i, /\bquants?\b/i],
  },
  {
    topic: 'Logical Reasoning',
    patterns: [/\blogical reasoning\b/i, /\breasoning\b/i, /\bpuzzles?\b/i],
  },
  {
    topic: 'Verbal Ability',
    patterns: [/\bverbal ability\b/i, /\bverbal reasoning\b/i, /\breading comprehension\b/i],
  },
  {
    topic: 'Coding',
    patterns: [/\bcoding\b/i, /\bprogramming\b/i],
  },
  {
    topic: 'Projects',
    patterns: [/\bprojects?\b/i],
  },
  {
    topic: 'HR Questions',
    patterns: [
      /\bhr\s+(?:questions?|round|interview)\b/i,
      /\bhuman resources?\b/i,
      /\bbehavioral\b/i,
    ],
  },
];

/**
 * Counts topic mentions across distinct eligible experiences (at most once per experienceId).
 */
export function analyzeTopicsFromDocuments(documents = []) {
  // Deduplicate by experienceId and exclude any flagged documents
  const uniqueByExp = new Map();
  for (const doc of documents) {
    if (!doc || doc.needsReview) continue;
    const expId = String(doc.experienceId || '');
    const text = String(doc.combinedText ?? doc.text ?? '').trim();
    if (!expId || !text) continue;

    if (!uniqueByExp.has(expId)) {
      uniqueByExp.set(expId, text);
    } else {
      uniqueByExp.set(expId, `${uniqueByExp.get(expId)}\n${text}`);
    }
  }

  const totalExperiences = uniqueByExp.size;
  if (totalExperiences === 0) {
    return {
      totalExperiences: 0,
      analysisType: 'topic_mentions',
      distinctionNote:
        'Topic frequencies represent keyword mentions across distinct eligible experiences, not confirmed interview questions.',
      sampleSizeWarning: 'No eligible experiences available for topic analysis.',
      topics: [],
    };
  }

  const counts = new Map();
  for (const entry of TOPIC_DICTIONARY) {
    counts.set(entry.topic, 0);
  }

  for (const text of uniqueByExp.values()) {
    for (const entry of TOPIC_DICTIONARY) {
      const matched = entry.patterns.some((pattern) => pattern.test(text));
      if (matched) {
        counts.set(entry.topic, (counts.get(entry.topic) || 0) + 1);
      }
    }
  }

  const topics = Array.from(counts.entries())
    .filter(([, count]) => count > 0)
    .map(([topic, mentionCount]) => ({
      topic,
      mentionCount,
      totalExperiences,
      percentage: Number(((mentionCount / totalExperiences) * 100).toFixed(1)),
    }))
    .sort((a, b) => {
      if (b.mentionCount !== a.mentionCount) {
        return b.mentionCount - a.mentionCount;
      }
      return a.topic.localeCompare(b.topic);
    });

  return {
    totalExperiences,
    analysisType: 'topic_mentions',
    distinctionNote:
      'Topic frequencies represent keyword mentions across distinct eligible experiences, not confirmed interview questions.',
    sampleSizeWarning:
      totalExperiences === 1
        ? 'Only one eligible experience was analyzed; mentions reflect this single document rather than a general trend.'
        : null,
    topics,
  };
}

/**
 * Loads sanitized eligible company experiences via the shared knowledge cache
 * and returns topic frequency analysis.
 */
export async function analyzeCompanyTopics({
  companyId,
  maxExperiences = null,
  cache = defaultKnowledgeCache,
} = {}) {
  if (!companyId || !mongoose.Types.ObjectId.isValid(String(companyId))) {
    return {
      success: false,
      status: 'INVALID_COMPANY_ID',
      message: 'A valid companyId is required.',
      totalExperiences: 0,
      topics: [],
    };
  }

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
      totalExperiences: 0,
      topics: [],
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
      ...analyzeTopicsFromDocuments([]),
    };
  }

  const corpus = await cache.getOrBuildCompanyKnowledge({ company, experiences });
  const analysis = analyzeTopicsFromDocuments(corpus.eligibleDocuments);

  return {
    success: true,
    status: corpus.eligibleDocuments.length > 0 ? 'SUCCESS' : 'EMPTY_KNOWLEDGE_BASE',
    companyName: company.name,
    cacheHit: corpus.cacheHit,
    ...analysis,
  };
}
