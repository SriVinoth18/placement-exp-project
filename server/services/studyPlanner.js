const MIN_DAYS = 1;
const MAX_DAYS = 30;
const MIN_HOURS_PER_DAY = 0.5;
const MAX_HOURS_PER_DAY = 12;
const MAX_TOPIC_LIST_LENGTH = 20;

export const SUPPORTED_LANGUAGES = Object.freeze([
  'Java',
  'Python',
  'C++',
  'C',
  'JavaScript',
]);

function normalizePreferredLanguage(rawLanguage) {
  if (rawLanguage === undefined || rawLanguage === null) {
    return '';
  }
  if (typeof rawLanguage !== 'string') {
    throw new StudyPlannerError('preferredLanguage must be a string.');
  }
  const trimmed = normalizeTopicLabel(rawLanguage);
  if (!trimmed || trimmed.toLowerCase() === 'no preference') {
    return '';
  }
  const matched = SUPPORTED_LANGUAGES.find(
    (lang) => lang.toLowerCase() === trimmed.toLowerCase()
  );
  if (!matched) {
    throw new StudyPlannerError(
      `Unsupported preferredLanguage. Choose one of: ${SUPPORTED_LANGUAGES.join(', ')}, or No preference.`
    );
  }
  return matched;
}

export class StudyPlannerError extends Error {
  constructor(message, { code = 'INVALID_SCHEDULE_INPUT', statusCode = 400 } = {}) {
    super(message);
    this.name = 'StudyPlannerError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function normalizeTopicLabel(topic) {
  return String(topic || '').trim().replace(/\s+/g, ' ');
}

function sanitizeTopicList(list, fieldName) {
  if (list === undefined || list === null) {
    return [];
  }
  if (!Array.isArray(list)) {
    throw new StudyPlannerError(`${fieldName} must be an array of topic names.`);
  }
  if (list.length > MAX_TOPIC_LIST_LENGTH) {
    throw new StudyPlannerError(
      `${fieldName} cannot exceed ${MAX_TOPIC_LIST_LENGTH} items.`
    );
  }

  const seen = new Set();
  const cleaned = [];
  for (const item of list) {
    if (typeof item !== 'string') {
      throw new StudyPlannerError(`${fieldName} entries must be strings.`);
    }
    const label = normalizeTopicLabel(item);
    if (!label) continue;
    const key = label.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      cleaned.push(label);
    }
  }
  return cleaned;
}

export function validateScheduleInputs({
  daysAvailable,
  hoursPerDay,
  preferredLanguage = '',
  strongTopics = [],
  weakTopics = [],
} = {}) {
  const days = Number(daysAvailable);
  if (!Number.isInteger(days) || days < MIN_DAYS || days > MAX_DAYS) {
    throw new StudyPlannerError(
      `daysAvailable must be an integer between ${MIN_DAYS} and ${MAX_DAYS}.`
    );
  }

  const hours = Number(hoursPerDay);
  if (!Number.isFinite(hours) || hours < MIN_HOURS_PER_DAY || hours > MAX_HOURS_PER_DAY) {
    throw new StudyPlannerError(
      `hoursPerDay must be a number between ${MIN_HOURS_PER_DAY} and ${MAX_HOURS_PER_DAY}.`
    );
  }

  const cleanLanguage = normalizePreferredLanguage(preferredLanguage);
  const cleanStrong = sanitizeTopicList(strongTopics, 'strongTopics');
  const cleanWeak = sanitizeTopicList(weakTopics, 'weakTopics');

  return {
    daysAvailable: days,
    hoursPerDay: Number(hours.toFixed(2)),
    dailyBudgetMinutes: Math.round(hours * 60),
    preferredLanguage: cleanLanguage,
    strongTopics: cleanStrong,
    weakTopics: cleanWeak,
  };
}

function inferRoundTopics(rounds = []) {
  const inferred = new Set();
  const roundHints = [
    { topic: 'Coding Practice', regex: /\b(coding|programming|dsa|algorithm|online assessment|test)\b/i },
    { topic: 'Aptitude', regex: /\b(aptitude|quantitative|logical|reasoning|verbal|mcq)\b/i },
    { topic: 'DBMS', regex: /\b(dbms|database|sql)\b/i },
    { topic: 'OOPS', regex: /\b(oops?|object[- ]oriented)\b/i },
    { topic: 'Projects', regex: /\b(project|resume|system design)\b/i },
    { topic: 'HR Questions', regex: /\b(hr|behavioral|managerial|communication)\b/i },
  ];

  for (const round of rounds) {
    const combined = `${round?.name || ''} ${round?.description || ''} ${round?.tips || ''}`;
    for (const hint of roundHints) {
      if (hint.regex.test(combined)) {
        inferred.add(hint.topic);
      }
    }
  }

  return Array.from(inferred);
}

function buildPrioritizedTopics({
  preferredLanguage,
  strongTopics,
  weakTopics,
  rounds,
  topicStatistics,
}) {
  const topicMap = new Map();

  function upsertTopic(label, baseBoost, reasonTag) {
    const clean = normalizeTopicLabel(label);
    if (!clean) return;
    const key = clean.toLowerCase();
    const existing = topicMap.get(key) || {
      topic: clean,
      score: 0,
      reasons: new Set(),
      isStrong: false,
      isWeak: false,
    };
    existing.score += baseBoost;
    if (reasonTag) existing.reasons.add(reasonTag);
    topicMap.set(key, existing);
  }

  // 1. Historical company topic mentions (actual stats only)
  for (const stat of topicStatistics || []) {
    if (!stat?.topic || !stat.mentionCount) continue;
    const pct = Number(stat.percentage || 0);
    upsertTopic(stat.topic, 18 + Math.round((pct / 100) * 32), 'company_experience_mention');
  }

  // 2. Topics aligned with official recruitment rounds
  for (const roundTopic of inferRoundTopics(rounds)) {
    upsertTopic(roundTopic, 22, 'recruitment_round_alignment');
  }

  // 3. Practical coding practice baseline
  const codingLabel = preferredLanguage
    ? `${preferredLanguage} Coding Practice`
    : 'Practical Coding Problems';
  upsertTopic(codingLabel, 28, 'practical_coding');

  // 4. Student weaknesses receive strong boost
  for (const weak of weakTopics) {
    const key = weak.toLowerCase();
    upsertTopic(weak, 45, 'weak_topic_priority');
    const entry = topicMap.get(key);
    if (entry) entry.isWeak = true;
  }

  // 5. Student strengths are reduced in priority, never eliminated
  for (const strong of strongTopics) {
    const key = strong.toLowerCase();
    if (!topicMap.has(key)) {
      upsertTopic(strong, 12, 'strong_topic_maintenance');
    } else {
      const entry = topicMap.get(key);
      entry.reasons.add('strong_topic_maintenance');
    }
    const entry = topicMap.get(key);
    if (entry && !entry.isWeak) {
      entry.isStrong = true;
      entry.score = Math.max(8, Math.round(entry.score * 0.45));
    }
  }

  // Fallback baseline if company had neither stats nor rounds yet
  if (topicMap.size <= 1) {
    upsertTopic('Data Structures & Algorithms', 24, 'core_placement_foundation');
    upsertTopic('Core CS Fundamentals (DBMS, OOPS, OS)', 18, 'core_placement_foundation');
    upsertTopic('HR & Behavioral Preparation', 14, 'interview_readiness');
  }

  return Array.from(topicMap.values())
    .map((entry) => ({
      topic: entry.topic,
      priorityScore: entry.score,
      reasonTags: Array.from(entry.reasons).sort(),
      isWeak: entry.isWeak,
      isStrong: entry.isStrong,
    }))
    .sort((a, b) => {
      if (b.priorityScore !== a.priorityScore) {
        return b.priorityScore - a.priorityScore;
      }
      return a.topic.localeCompare(b.topic);
    });
}

function buildActivityDescription(topic, category, preferredLanguage) {
  if (category === 'revision') {
    return `Timed revision and error-log review of ${topic}`;
  }
  if (category === 'practice') {
    const langSuffix = preferredLanguage ? ` in ${preferredLanguage}` : '';
    return `Solve timed practice problems and mock interview questions for ${topic}${langSuffix}`;
  }
  if (category === 'maintenance') {
    return `Light refresher and quick self-quiz on ${topic}`;
  }
  return `Focused concept review and targeted problem solving on ${topic}`;
}

function distributeMinutes(weights, totalMinutes) {
  const sumWeights = weights.reduce((s, w) => s + w, 0) || 1;
  const allocations = weights.map((w) => Math.floor((w / sumWeights) * totalMinutes));
  let remainder = totalMinutes - allocations.reduce((s, m) => s + m, 0);

  let idx = 0;
  while (remainder > 0 && allocations.length > 0) {
    allocations[idx % allocations.length] += 1;
    remainder -= 1;
    idx += 1;
  }
  return allocations;
}

/**
 * Deterministically generates a personalized, time-bounded preparation schedule.
 */
export function createDeterministicStudySchedule({
  daysAvailable,
  hoursPerDay,
  preferredLanguage = '',
  strongTopics = [],
  weakTopics = [],
  companyName = 'Target Company',
  rounds = [],
  topicStatistics = [],
} = {}) {
  const validated = validateScheduleInputs({
    daysAvailable,
    hoursPerDay,
    preferredLanguage,
    strongTopics,
    weakTopics,
  });

  const prioritizedTopics = buildPrioritizedTopics({
    preferredLanguage: validated.preferredLanguage,
    strongTopics: validated.strongTopics,
    weakTopics: validated.weakTopics,
    rounds,
    topicStatistics,
  });

  const { dailyBudgetMinutes } = validated;
  const maxBlocksPerDay =
    dailyBudgetMinutes <= 45
      ? 1
      : dailyBudgetMinutes <= 90
        ? 2
        : dailyBudgetMinutes <= 240
          ? 3
          : 4;

  const days = [];
  let cursor = 0;

  for (let day = 1; day <= validated.daysAvailable; day++) {
    const isFinalDay = day === validated.daysAvailable && validated.daysAvailable >= 2;
    const isRevisionCheckpoint = validated.daysAvailable >= 4 && day % 3 === 0 && !isFinalDay;

    const selectedSlots = [];
    const usedTopicsToday = new Set();

    // Reserve final block on final day or checkpoints for revision & mock interview practice
    const studySlotsCount =
      (isFinalDay || isRevisionCheckpoint) && maxBlocksPerDay >= 2
        ? maxBlocksPerDay - 1
        : maxBlocksPerDay;

    for (let slot = 0; slot < studySlotsCount; slot++) {
      let picked = null;
      for (let probe = 0; probe < prioritizedTopics.length; probe++) {
        const candidate = prioritizedTopics[(cursor + probe) % prioritizedTopics.length];
        if (!usedTopicsToday.has(candidate.topic)) {
          picked = candidate;
          cursor = (cursor + probe + 1) % prioritizedTopics.length;
          break;
        }
      }
      if (!picked) {
        picked = prioritizedTopics[slot % prioritizedTopics.length];
      }
      usedTopicsToday.add(picked.topic);

      const category = picked.isStrong
        ? 'maintenance'
        : picked.reasonTags.includes('practical_coding')
          ? 'practice'
          : 'focus';

      selectedSlots.push({
        topic: picked.topic,
        weight: Math.max(10, picked.priorityScore),
        category,
      });
    }

    if ((isFinalDay || isRevisionCheckpoint) && maxBlocksPerDay >= 2) {
      const reviewTopic = isFinalDay
        ? `${companyName} Mock Interview & Full Revision`
        : 'Mixed Timed Revision & Mistake Review';
      selectedSlots.push({
        topic: reviewTopic,
        weight: Math.max(20, prioritizedTopics[0]?.priorityScore || 25),
        category: 'revision',
      });
    }

    const minutesPerSlot = distributeMinutes(
      selectedSlots.map((s) => s.weight),
      dailyBudgetMinutes
    );

    const activities = selectedSlots
      .map((slot, idx) => ({
        topic: slot.topic,
        activity: buildActivityDescription(
          slot.topic,
          slot.category,
          validated.preferredLanguage
        ),
        durationMinutes: minutesPerSlot[idx],
        category: slot.category,
      }))
      .filter((a) => a.durationMinutes > 0);

    const totalDailyMinutes = activities.reduce((sum, a) => sum + a.durationMinutes, 0);
    const dayTopics = activities.map((a) => a.topic);

    const dailyObjective = isFinalDay
      ? `Simulate ${companyName} interview conditions and consolidate key concepts`
      : isRevisionCheckpoint
        ? `Strengthen retention with mixed timed practice and weak-area revision`
        : `Build depth in ${dayTopics.slice(0, 2).join(' and ')}`;

    days.push({
      day,
      dailyObjective,
      topics: dayTopics,
      activities,
      totalMinutes: totalDailyMinutes,
    });
  }

  const totalPlannedMinutes = days.reduce((sum, d) => sum + d.totalMinutes, 0);

  return {
    isRecommendation: true,
    disclaimer:
      'Recommended study schedule calculated deterministically from your stated preferences and available company data.',
    companyName,
    daysAvailable: validated.daysAvailable,
    hoursPerDay: validated.hoursPerDay,
    preferredLanguage: validated.preferredLanguage || null,
    strongTopics: validated.strongTopics,
    weakTopics: validated.weakTopics,
    totalPlannedMinutes,
    prioritizedTopics: prioritizedTopics.map(({ topic, priorityScore, reasonTags }) => ({
      topic,
      priorityScore,
      reasonTags,
    })),
    days,
  };
}
