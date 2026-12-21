import { Type } from '@google/genai';

export const AGENT_TOOL_NAMES = Object.freeze([
  'getCompanyDetails',
  'getRecruitmentRounds',
  'searchPlacementExperiences',
  'getTopicFrequency',
  'generateStudySchedule',
]);

export const TOOL_ACTIVITY_LABELS = Object.freeze({
  getCompanyDetails: 'Retrieved company details',
  getRecruitmentRounds: 'Retrieved recruitment rounds',
  searchPlacementExperiences: 'Searched placement experiences',
  getTopicFrequency: 'Analysed placement topics',
  generateStudySchedule: 'Generated personalized schedule',
});

// Function declarations intentionally omit companyId so the model cannot override company scope
export const AGENT_FUNCTION_DECLARATIONS = [
  {
    name: 'getCompanyDetails',
    description:
      'Retrieve public overview details for the currently selected company, including name, description, official website, recruitment round count, and available senior experience count.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'getRecruitmentRounds',
    description:
      'Retrieve the structured recruitment process rounds for the currently selected company, sorted by round order, with descriptions, durations, and tips.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'searchPlacementExperiences',
    description:
      'Search sanitized senior placement experience PDFs for the currently selected company using TF-IDF and cosine similarity. Returns relevant passages with source IDs (e.g., S1, S2), page numbers, year, role, and similarity scores.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description:
            'Focused search query describing the placement topic, round, coding questions, HR questions, or aptitude topics to look up.',
        },
        topK: {
          type: Type.INTEGER,
          description: 'Optional number of top passages to retrieve (between 1 and 6, defaults to 4).',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'getTopicFrequency',
    description:
      'Analyse how frequently placement preparation topics (such as Java, Python, C++, SQL, DBMS, OOPS, Aptitude, Coding, HR Questions) are mentioned across distinct eligible senior experience PDFs for the currently selected company.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'generateStudySchedule',
    description:
      'Generate a deterministic personalized day-by-day study schedule using the student preferences and actual company rounds/topic frequencies from the backend.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        daysAvailable: {
          type: Type.INTEGER,
          description: 'Total number of preparation days available (integer between 1 and 30).',
        },
        hoursPerDay: {
          type: Type.NUMBER,
          description: 'Study hours available per day (number between 0.5 and 12).',
        },
        preferredLanguage: {
          type: Type.STRING,
          description: 'Optional preferred programming language such as Java, Python, or C++.',
        },
        strongTopics: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Optional list of topics the student is already confident in.',
        },
        weakTopics: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Optional list of topics the student needs extra practice on.',
        },
      },
      required: ['daysAvailable', 'hoursPerDay'],
    },
  },
];

export const GEMINI_AGENT_TOOLS = [
  {
    functionDeclarations: AGENT_FUNCTION_DECLARATIONS,
  },
];

/**
 * Validates model-supplied tool name and arguments strictly on the backend.
 */
export function validateToolCall(name, rawArgs) {
  if (!AGENT_TOOL_NAMES.includes(name)) {
    return {
      valid: false,
      error: `Tool "${String(name)}" is not registered.`,
    };
  }

  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};

  if (name === 'getCompanyDetails' || name === 'getRecruitmentRounds' || name === 'getTopicFrequency') {
    return { valid: true, args: {} };
  }

  if (name === 'searchPlacementExperiences') {
    if (typeof args.query !== 'string' || !args.query.trim()) {
      return { valid: false, error: 'searchPlacementExperiences requires a non-empty string "query".' };
    }
    const cleanArgs = { query: args.query.trim().slice(0, 300) };
    if (args.topK !== undefined) {
      const topKNum = Number(args.topK);
      if (!Number.isFinite(topKNum) || topKNum < 1 || topKNum > 20) {
        return { valid: false, error: 'topK must be a valid positive number.' };
      }
      cleanArgs.topK = Math.min(Math.max(1, Math.floor(topKNum)), 6);
    }
    return { valid: true, args: cleanArgs };
  }

  if (name === 'generateStudySchedule') {
    const cleanArgs = {};
    if (args.daysAvailable !== undefined) cleanArgs.daysAvailable = args.daysAvailable;
    if (args.hoursPerDay !== undefined) cleanArgs.hoursPerDay = args.hoursPerDay;
    if (args.preferredLanguage !== undefined) cleanArgs.preferredLanguage = args.preferredLanguage;
    if (args.strongTopics !== undefined) cleanArgs.strongTopics = args.strongTopics;
    if (args.weakTopics !== undefined) cleanArgs.weakTopics = args.weakTopics;
    return { valid: true, args: cleanArgs };
  }

  return { valid: false, error: 'Unsupported tool call.' };
}
