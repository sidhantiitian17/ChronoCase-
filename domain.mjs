const MS_PER_HOUR = 3_600_000;

const PRIORITY_BUFFERS_HOURS = Object.freeze({
  urgent: 2,
  high: 1,
  normal: 0,
  low: 0,
});

const DEPENDENCY_BUFFER_TRIGGERS = new Set(['finance', 'dmc']);
const DEPENDENCY_BUFFER_HOURS = 2;

const SLA_BREACHED_SLACK_HOURS = 0.5;
const SLA_AT_RISK_SLACK_HOURS = 4;
const SLA_AT_RISK_CONTACTS = 3;

const QSCORE_MIN_SLACK_HOURS = 0.5;
const QSCORE_SLACK_WEIGHT = 100;
const QSCORE_TIER_BASE = 4;
const QSCORE_TIER_WEIGHT = 25;
const QSCORE_CONTACT_WEIGHT = 15;
const MIN_TIER = 1;
const MAX_TIER = 4;

function assertFiniteNumber(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${label} must be a finite number`);
  }
  return value;
}

function assertNonNegativeNumber(value, label) {
  assertFiniteNumber(value, label);
  if (value < 0) {
    throw new RangeError(`${label} must be >= 0`);
  }
  return value;
}

/**
 * Parse a timestamp (Date, epoch ms, or ISO string) into epoch milliseconds.
 * @param {string|number|Date} value
 * @param {string} label
 * @returns {number}
 */
function toTimestampMs(value, label) {
  if (value instanceof Date) {
    const ms = value.getTime();
    if (!Number.isFinite(ms)) {
      throw new RangeError(`Invalid ${label} Date`);
    }
    return ms;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new RangeError(`Invalid ${label} timestamp`);
    }
    return value;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const ms = Date.parse(value);
    if (!Number.isFinite(ms)) {
      throw new RangeError(`Invalid ${label} date string: "${value}"`);
    }
    return ms;
  }
  throw new TypeError(`${label} must be a valid ISO string, Date, or epoch milliseconds`);
}

function parseTimeWindow(window, label) {
  if (!window || typeof window !== 'object') {
    throw new TypeError(`${label} must be an object`);
  }
  const startMs = toTimestampMs(window.start, `${label}.start`);
  const endMs = toTimestampMs(window.end, `${label}.end`);
  if (endMs < startMs) {
    throw new RangeError(`${label} has end before start`);
  }
  return { startMs, endMs };
}

/**
 * Normalize and merge overlapping/adjacent intervals into sorted disjoint [startMs, endMs] pairs.
 * @param {Array<{start: string|number|Date, end: string|number|Date}>} intervals
 * @returns {Array<{startMs: number, endMs: number}>}
 */
function mergeIntervals(intervals = []) {
  if (!Array.isArray(intervals)) {
    throw new TypeError('blackoutIntervals must be an array');
  }
  if (intervals.length === 0) {
    return [];
  }

  const parsed = intervals.map((interval, index) => parseTimeWindow(interval, `interval[${index}]`));

  parsed.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  const merged = [parsed[0]];
  for (let i = 1; i < parsed.length; i += 1) {
    const current = parsed[i];
    const previous = merged[merged.length - 1];
    if (current.startMs <= previous.endMs) {
      previous.endMs = Math.max(previous.endMs, current.endMs);
    } else {
      merged.push({ ...current });
    }
  }
  return merged;
}

/**
 * Compute total overlapping hours between merged intervals and [windowStartMs, windowEndMs].
 * @param {Array<{startMs: number, endMs: number}>} mergedIntervals
 * @param {number} windowStartMs
 * @param {number} windowEndMs
 * @returns {number}
 */
function calculateOverlapHours(mergedIntervals, windowStartMs, windowEndMs) {
  if (windowEndMs <= windowStartMs || mergedIntervals.length === 0) {
    return 0;
  }
  let overlapMs = 0;
  for (const { startMs, endMs } of mergedIntervals) {
    if (endMs <= windowStartMs) {
      continue;
    }
    if (startMs >= windowEndMs) {
      break;
    }
    const clippedStart = Math.max(startMs, windowStartMs);
    const clippedEnd = Math.min(endMs, windowEndMs);
    if (clippedEnd > clippedStart) {
      overlapMs += clippedEnd - clippedStart;
    }
  }
  return overlapMs / MS_PER_HOUR;
}

function resolveEarliestDeadlineMs(caseInput) {
  const candidates = [];
  if (caseInput.lcd !== undefined && caseInput.lcd !== null) {
    candidates.push(toTimestampMs(caseInput.lcd, 'lcd'));
  }
  const checkinValue = caseInput.checkin ?? caseInput.checkIn;
  if (checkinValue !== undefined && checkinValue !== null) {
    candidates.push(toTimestampMs(checkinValue, 'checkin'));
  }
  if (candidates.length === 0) {
    throw new TypeError('Case must provide at least one deadline (lcd or checkin)');
  }
  return Math.min(...candidates);
}

function resolvePriorityBufferHours(priority = 'normal') {
  if (typeof priority !== 'string') {
    throw new TypeError('priority must be a string');
  }
  const normalized = priority.trim().toLowerCase();
  if (!Object.hasOwn(PRIORITY_BUFFERS_HOURS, normalized)) {
    throw new RangeError(`Unknown priority "${priority}"`);
  }
  return PRIORITY_BUFFERS_HOURS[normalized];
}

function resolveDependencyBufferHours(dependencies = []) {
  if (!Array.isArray(dependencies)) {
    throw new TypeError('dependencies must be an array');
  }
  const hasBufferDependency = dependencies.some(
    (dep) => typeof dep === 'string' && DEPENDENCY_BUFFER_TRIGGERS.has(dep.trim().toLowerCase())
  );
  return hasBufferDependency ? DEPENDENCY_BUFFER_HOURS : 0;
}

/**
 * Calculate travel slack in hours:
 * min(LCD, checkin) - now - overlapping blackout intervals - dependency buffer (2h finance/DMC) - priority buffer (urgent 2h, high 1h).
 * @param {object} caseInput
 * @param {string|number|Date} now
 * @returns {{
 *   slackHours: number,
 *   effectiveDeadlineMs: number,
 *   rawHours: number,
 *   blackoutHours: number,
 *   dependencyBufferHours: number,
 *   priorityBufferHours: number
 * }}
 */
export function calculateTravelSlack(caseInput, now) {
  if (!caseInput || typeof caseInput !== 'object') {
    throw new TypeError('caseInput must be an object');
  }

  const nowMs = toTimestampMs(now, 'now');
  const effectiveDeadlineMs = resolveEarliestDeadlineMs(caseInput);
  const mergedBlackouts = mergeIntervals(caseInput.blackoutIntervals ?? []);

  const rawHours = (effectiveDeadlineMs - nowMs) / MS_PER_HOUR;
  const blackoutHours = calculateOverlapHours(mergedBlackouts, nowMs, effectiveDeadlineMs);
  const dependencyBufferHours = resolveDependencyBufferHours(caseInput.dependencies ?? []);
  const priorityBufferHours = resolvePriorityBufferHours(caseInput.priority ?? 'normal');

  const slackHours = rawHours - blackoutHours - dependencyBufferHours - priorityBufferHours;

  return {
    slackHours,
    effectiveDeadlineMs,
    rawHours,
    blackoutHours,
    dependencyBufferHours,
    priorityBufferHours,
  };
}

/**
 * Evaluate SLA risk status and automatic EM escalation from slackHours and contacts.
 * @param {{ slackHours: number, contacts?: number }} input
 * @returns {{ status: 'breached' | 'at_risk' | 'on_track', autoEM: boolean, reasons: string[] }}
 */
export function evaluateCaseRisk({ slackHours, contacts = 0 }) {
  assertFiniteNumber(slackHours, 'slackHours');
  assertNonNegativeNumber(contacts, 'contacts');

  if (slackHours <= SLA_BREACHED_SLACK_HOURS) {
    return {
      status: 'breached',
      autoEM: true,
      reasons: [`slackHours (${slackHours}) <= ${SLA_BREACHED_SLACK_HOURS}h`],
    };
  }

  const reasons = [];
  if (slackHours <= SLA_AT_RISK_SLACK_HOURS) {
    reasons.push(`slackHours (${slackHours}) <= ${SLA_AT_RISK_SLACK_HOURS}h`);
  }
  if (contacts >= SLA_AT_RISK_CONTACTS) {
    reasons.push(`contacts (${contacts}) >= ${SLA_AT_RISK_CONTACTS}`);
  }

  if (reasons.length > 0) {
    return {
      status: 'at_risk',
      autoEM: false,
      reasons,
    };
  }

  return {
    status: 'on_track',
    autoEM: false,
    reasons: [],
  };
}

/**
 * Compute Qscore = 100 / max(0.5, slackHours) + 25 * (4 - tier) + 15 * contacts.
 * @param {{ slackHours: number, tier: number, contacts?: number }} input
 * @returns {number}
 */
export function calculateQscore({ slackHours, tier, contacts = 0 }) {
  assertFiniteNumber(slackHours, 'slackHours');
  assertFiniteNumber(tier, 'tier');
  if (tier < MIN_TIER || tier > MAX_TIER) {
    throw new RangeError(`tier must be between ${MIN_TIER} and ${MAX_TIER}`);
  }
  assertNonNegativeNumber(contacts, 'contacts');

  const urgencyComponent = QSCORE_SLACK_WEIGHT / Math.max(QSCORE_MIN_SLACK_HOURS, slackHours);
  const tierComponent = QSCORE_TIER_WEIGHT * (QSCORE_TIER_BASE - tier);
  const contactsComponent = QSCORE_CONTACT_WEIGHT * contacts;
  return urgencyComponent + tierComponent + contactsComponent;
}

/**
 * Assess a travel case by computing slack, SLA risk / autoEM, and Qscore.
 * @param {object} caseInput
 * @param {string|number|Date} now
 * @returns {{
 *   id: string | undefined,
 *   slack: ReturnType<typeof calculateTravelSlack>,
 *   risk: ReturnType<typeof evaluateCaseRisk>,
 *   qscore: number
 * }}
 */
export function assessCase(caseInput, now) {
  const slack = calculateTravelSlack(caseInput, now);
  const contacts = caseInput.contacts ?? 0;
  const tier = caseInput.tier ?? MAX_TIER;
  const risk = evaluateCaseRisk({ slackHours: slack.slackHours, contacts });
  const qscore = calculateQscore({ slackHours: slack.slackHours, tier, contacts });

  return {
    id: caseInput.id,
    slack,
    risk,
    qscore,
  };
}

function extractTbohEntry(entry, index) {
  if (typeof entry === 'number') {
    return {
      index,
      raw: assertNonNegativeNumber(entry, `entries[${index}]`),
    };
  }
  if (!entry || typeof entry !== 'object') {
    throw new TypeError(`entries[${index}] must be a number or object`);
  }
  const rawValue = entry.tboh ?? entry.load;
  const raw = assertNonNegativeNumber(rawValue, `entries[${index}].tboh`);
  const capacityValue = entry.capacity ?? entry.maxTboh;
  const capacity =
    capacityValue !== undefined && capacityValue !== null
      ? assertNonNegativeNumber(capacityValue, `entries[${index}].capacity`)
      : undefined;

  return {
    ...(entry.id !== undefined ? { id: entry.id } : {}),
    index,
    raw,
    ...(capacity !== undefined ? { capacity } : {}),
  };
}

function normalizeAgainstCapacity(raw, capacity) {
  const ratio = capacity > 0 ? raw / capacity : raw > 0 ? Infinity : 0;
  const normalized = capacity > 0 ? Math.min(1, raw / capacity) : raw > 0 ? 1 : 0;
  return { ratio, normalized };
}

const COHORT_NORMALIZERS = Object.freeze({
  minmax(entries) {
    const values = entries.map((e) => e.raw);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min;
    return entries.map((entry) => ({
      ...entry,
      normalized: span > 0 ? (entry.raw - min) / span : 0,
      method: 'minmax',
    }));
  },
  max(entries) {
    const max = Math.max(...entries.map((e) => e.raw));
    return entries.map((entry) => ({
      ...entry,
      normalized: max > 0 ? entry.raw / max : 0,
      method: 'max',
    }));
  },
  sum(entries) {
    const total = entries.reduce((acc, e) => acc + e.raw, 0);
    return entries.map((entry) => ({
      ...entry,
      normalized: total > 0 ? entry.raw / total : 0,
      method: 'sum',
    }));
  },
  capacity(entries) {
    return entries.map((entry) => {
      if (entry.capacity === undefined) {
        throw new TypeError(`entries[${entry.index}] requires capacity or maxTboh for capacity normalization`);
      }
      const { ratio, normalized } = normalizeAgainstCapacity(entry.raw, entry.capacity);
      return {
        ...entry,
        ratio,
        normalized,
        method: 'capacity',
      };
    });
  },
});

/**
 * Normalize TBOH (Total Backlog On Hand) for either a single capacity-bounded record
 * or an array of numbers/records using 'minmax', 'max', 'sum', or 'capacity'.
 * @param {object|Array<number|object>} input
 * @param {{ method?: 'minmax' | 'max' | 'sum' | 'capacity' }} [options]
 */
export function normalizeTboh(input, options = {}) {
  if (!Array.isArray(input)) {
    const entry = extractTbohEntry(input, 0);
    if (entry.capacity === undefined) {
      throw new TypeError('Single TBOH entry requires capacity or maxTboh');
    }
    const { ratio, normalized } = normalizeAgainstCapacity(entry.raw, entry.capacity);
    return {
      ...(entry.id !== undefined ? { id: entry.id } : {}),
      raw: entry.raw,
      capacity: entry.capacity,
      ratio,
      normalized,
      method: 'capacity',
    };
  }

  if (input.length === 0) {
    return [];
  }

  const entries = input.map((item, idx) => extractTbohEntry(item, idx));
  const defaultMethod = entries.every((e) => e.capacity !== undefined) ? 'capacity' : 'minmax';
  const method = options.method ?? defaultMethod;

  if (!Object.hasOwn(COHORT_NORMALIZERS, method)) {
    throw new RangeError(`Unknown TBOH normalization method "${method}"`);
  }

  return COHORT_NORMALIZERS[method](entries);
}

function normalizeToken(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function isAgentAvailable(agent) {
  if (typeof agent.available === 'boolean') {
    if (!agent.available) {
      return false;
    }
    if (agent.availability === undefined) {
      return true;
    }
  }
  if (typeof agent.availability === 'string') {
    return normalizeToken(agent.availability) === 'available';
  }
  return false;
}

function isAgentOnShift(agent, nowMs) {
  if (typeof agent.onShift === 'boolean') {
    return agent.onShift;
  }
  const shiftWindows = Array.isArray(agent.shifts)
    ? agent.shifts
    : agent.shift
      ? [agent.shift]
      : [];
  if (shiftWindows.length === 0 || nowMs === undefined) {
    return false;
  }
  return shiftWindows.some((window, idx) => {
    const { startMs, endMs } = parseTimeWindow(window, `agent(${agent.id}).shift[${idx}]`);
    return nowMs >= startMs && nowMs < endMs;
  });
}

function evaluateCandidate(agent, context) {
  if (!agent || typeof agent !== 'object' || typeof agent.id !== 'string' || agent.id.length === 0) {
    throw new TypeError('Each agent must be an object with a non-empty string id');
  }

  const load = assertNonNegativeNumber(agent.load ?? 0, `agent(${agent.id}).load`);
  const capacity = assertNonNegativeNumber(agent.capacity ?? 0, `agent(${agent.id}).capacity`);
  const remainingCapacity = Math.max(0, capacity - load);
  const { ratio: utilizationRatio, normalized: utilization } = normalizeAgainstCapacity(load, capacity);

  const normalizedTboh =
    agent.tboh !== undefined && agent.tboh !== null
      ? normalizeTboh({
          tboh: agent.tboh,
          capacity: agent.maxTboh ?? capacity,
        }).normalized
      : utilization;

  const availability = isAgentAvailable(agent);
  const shift = isAgentOnShift(agent, context.nowMs);

  const agentSkillSet = new Set((agent.skills ?? []).map(normalizeToken).filter(Boolean));
  const missingSkills = context.requiredSkills.filter((skill) => !agentSkillSet.has(normalizeToken(skill)));
  const skills = missingSkills.length === 0;

  const capacityOk = capacity > 0 && load < capacity;
  const regionMatch =
    context.caseRegion === '' ? true : normalizeToken(agent.region) === context.caseRegion;

  const rejectedReasons = [];
  if (!availability) {
    rejectedReasons.push('unavailable');
  }
  if (!shift) {
    rejectedReasons.push('off-shift');
  }
  if (!skills) {
    rejectedReasons.push(`missing skills: ${missingSkills.join(', ')}`);
  }
  if (!capacityOk) {
    rejectedReasons.push(`at or over capacity (${load}/${capacity})`);
  }
  if (!regionMatch) {
    rejectedReasons.push(`region mismatch (${agent.region ?? 'none'} !== ${context.rawRegion})`);
  }

  const passesBaseChecks = availability && shift && skills && capacityOk;

  return {
    agentId: agent.id,
    region: agent.region ?? null,
    checks: {
      availability,
      shift,
      skills,
      capacity: capacityOk,
      region: regionMatch,
    },
    missingSkills,
    load,
    capacity,
    remainingCapacity,
    utilization: utilizationRatio === Infinity ? 1 : utilizationRatio,
    normalizedTboh,
    eligibleRegional: passesBaseChecks && regionMatch,
    eligibleOverflow: passesBaseChecks,
    selected: false,
    rejectedReasons,
  };
}

function compareEligibleCandidates(a, b) {
  return (
    a.normalizedTboh - b.normalizedTboh ||
    a.utilization - b.utilization ||
    a.load - b.load ||
    b.remainingCapacity - a.remainingCapacity ||
    a.agentId.localeCompare(b.agentId)
  );
}

/**
 * Explainable pure routing across region, shift, skills, load, capacity, availability,
 * normalized TBOH tie-breaking, and global urgent overflow.
 * @param {object} caseInput
 * @param {Array<object>} agents
 * @param {{ now?: string|number|Date, allowGlobalUrgentOverflow?: boolean }} [options]
 */
export function routeCase(caseInput, agents, options = {}) {
  if (!caseInput || typeof caseInput !== 'object') {
    throw new TypeError('caseInput must be an object');
  }
  if (!Array.isArray(agents)) {
    throw new TypeError('agents must be an array');
  }

  const priority = normalizeToken(caseInput.priority ?? 'normal');
  resolvePriorityBufferHours(priority);

  const nowInput = options.now ?? caseInput.now;
  const nowMs = nowInput !== undefined && nowInput !== null ? toTimestampMs(nowInput, 'now') : undefined;
  const requiredSkills = caseInput.requiredSkills ?? [];
  if (!Array.isArray(requiredSkills)) {
    throw new TypeError('requiredSkills must be an array');
  }
  const rawRegion = caseInput.region ?? '';
  const caseRegion = normalizeToken(rawRegion);
  const allowGlobalUrgentOverflow = options.allowGlobalUrgentOverflow ?? true;

  const evaluations = agents.map((agent) =>
    evaluateCandidate(agent, {
      nowMs,
      requiredSkills,
      caseRegion,
      rawRegion,
    })
  );

  const regionalPool = evaluations.filter((c) => c.eligibleRegional).sort(compareEligibleCandidates);
  const isUrgent = priority === 'urgent';
  const overflowPool =
    regionalPool.length === 0 && isUrgent && allowGlobalUrgentOverflow
      ? evaluations.filter((c) => c.eligibleOverflow).sort(compareEligibleCandidates)
      : [];

  let mode = 'unassigned';
  let winner = null;
  const reasons = [];

  if (regionalPool.length > 0) {
    mode = 'regional';
    winner = regionalPool[0];
    reasons.push(
      `Assigned to regional agent ${winner.agentId} (${winner.region}) with lowest normalizedTboh=${winner.normalizedTboh} and load=${winner.load}/${winner.capacity}`
    );
  } else if (overflowPool.length > 0) {
    mode = 'global_urgent_overflow';
    winner = overflowPool[0];
    reasons.push(
      `No eligible agent in region ${rawRegion || 'N/A'}; routed via global urgent overflow to ${winner.agentId} (${winner.region}) with normalizedTboh=${winner.normalizedTboh}`
    );
  } else {
    reasons.push(
      isUrgent && allowGlobalUrgentOverflow
        ? `No eligible agent found regionally (${rawRegion || 'N/A'}) or via global urgent overflow`
        : `No eligible agent found in region ${rawRegion || 'N/A'}`
    );
  }

  if (winner) {
    winner.selected = true;
  }

  return {
    assignedAgentId: winner ? winner.agentId : null,
    mode,
    selectedAgent: winner
      ? {
          id: winner.agentId,
          region: winner.region,
          load: winner.load,
          capacity: winner.capacity,
          utilization: winner.utilization,
          normalizedTboh: winner.normalizedTboh,
        }
      : null,
    reasons,
    candidates: evaluations,
  };
}
