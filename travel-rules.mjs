const MS_PER_HOUR = 3_600_000;
const PRIORITY_BUFFER_HOURS = { URGENT: 2, HIGH: 1 };
const NON_ESCALATABLE_STATUSES = new Set(['ESCALATED', 'RESOLVED', 'CLOSED']);

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertRecord(value, name) {
  if (!isRecord(value)) {
    throw new TypeError(`${name} must be an object`);
  }
}

function assertNonBlank(value, name) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(`${name} must be a non-blank string`);
  }
}

function assertInt(value, name) {
  if (!Number.isInteger(value)) {
    throw new TypeError(`${name} must be an integer`);
  }
}

function assertFinite(value, name, min = -Infinity, minInclusive = true) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${name} must be a finite number`);
  }
  if (minInclusive ? value < min : value <= min) {
    throw new RangeError(`${name} is out of range`);
  }
}

function computeBlackoutOverlapMs(blackouts, winStart, winEnd) {
  if (!Array.isArray(blackouts)) {
    throw new TypeError('blackouts must be an array');
  }
  const intervals = [];
  for (let i = 0; i < blackouts.length; i++) {
    const tuple = blackouts[i];
    if (!Array.isArray(tuple) || tuple.length !== 2) {
      throw new TypeError(`blackouts[${i}] must be a [start, end] pair`);
    }
    const [start, end] = tuple;
    assertInt(start, `blackouts[${i}][0]`);
    assertInt(end, `blackouts[${i}][1]`);
    if (end < start) {
      throw new RangeError(`blackouts[${i}] end must not precede start`);
    }
    if (winStart < winEnd) {
      const clampedStart = Math.max(start, winStart);
      const clampedEnd = Math.min(end, winEnd);
      if (clampedStart < clampedEnd) {
        intervals.push([clampedStart, clampedEnd]);
      }
    }
  }
  if (intervals.length === 0) {
    return 0;
  }
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let total = 0;
  let [curStart, curEnd] = intervals[0];
  for (let i = 1; i < intervals.length; i++) {
    const [s, e] = intervals[i];
    if (s <= curEnd) {
      if (e > curEnd) curEnd = e;
    } else {
      total += curEnd - curStart;
      curStart = s;
      curEnd = e;
    }
  }
  return total + (curEnd - curStart);
}

export function assess(input) {
  assertRecord(input, 'input');
  assertNonBlank(input.agency, 'agency');
  assertNonBlank(input.booking, 'booking');
  if (!Array.isArray(input.history)) {
    throw new TypeError('history must be an array');
  }
  assertInt(input.now, 'now');
  assertInt(input.lcd, 'lcd');
  assertInt(input.checkin, 'checkin');
  assertNonBlank(input.priority, 'priority');
  assertFinite(input.dependencyHours, 'dependencyHours', 0, true);
  assertNonBlank(input.status, 'status');

  const seenIds = new Set();
  for (let i = 0; i < input.history.length; i++) {
    const item = input.history[i];
    assertRecord(item, `history[${i}]`);
    assertNonBlank(item.agency, `history[${i}].agency`);
    assertNonBlank(item.booking, `history[${i}].booking`);
    assertNonBlank(item.id, `history[${i}].id`);
    if (item.agency === input.agency && item.booking === input.booking) {
      seenIds.add(item.id);
    }
  }

  const deadline = Math.min(input.lcd, input.checkin);
  const overlapMs = computeBlackoutOverlapMs(input.blackouts, input.now, deadline);
  const bufferHours = Object.hasOwn(PRIORITY_BUFFER_HOURS, input.priority)
    ? PRIORITY_BUFFER_HOURS[input.priority]
    : 0;
  const rawSlack = (deadline - input.now - overlapMs) / MS_PER_HOUR - bufferHours - input.dependencyHours;
  const slack = rawSlack === 0 ? 0 : rawSlack;
  const contacts = seenIds.size + 1;

  let risk = 'HEALTHY';
  if (slack <= 0.5) {
    risk = 'BREACHED';
  } else if (slack <= 4 || contacts >= 3) {
    risk = 'AT_RISK';
  }

  const escalate = risk === 'BREACHED' && !NON_ESCALATABLE_STATUSES.has(input.status);
  return { contacts, slack, risk, escalate };
}

function isShiftActive(start, end, hour) {
  if (start === end) return false;
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

export function selectAgent(agents, context) {
  if (!Array.isArray(agents)) {
    throw new TypeError('agents must be an array');
  }
  assertRecord(context, 'context');
  assertNonBlank(context.region, 'context.region');
  assertFinite(context.hour, 'context.hour', 0, true);
  if (context.hour >= 24) {
    throw new RangeError('context.hour must be < 24');
  }
  assertNonBlank(context.skill, 'context.skill');

  let bestId = null;
  let bestUtil = Infinity;

  for (let i = 0; i < agents.length; i++) {
    const agent = agents[i];
    assertRecord(agent, `agents[${i}]`);
    assertNonBlank(agent.id, `agents[${i}].id`);
    assertNonBlank(agent.region, `agents[${i}].region`);
    assertFinite(agent.start, `agents[${i}].start`, 0, true);
    if (agent.start >= 24) {
      throw new RangeError(`agents[${i}].start must be < 24`);
    }
    assertFinite(agent.end, `agents[${i}].end`, 0, true);
    if (agent.end > 24) {
      throw new RangeError(`agents[${i}].end must be <= 24`);
    }
    assertFinite(agent.load, `agents[${i}].load`, 0, true);
    assertFinite(agent.capacity, `agents[${i}].capacity`, 0, false);
    if (!Array.isArray(agent.skills)) {
      throw new TypeError(`agents[${i}].skills must be an array`);
    }
    for (let j = 0; j < agent.skills.length; j++) {
      assertNonBlank(agent.skills[j], `agents[${i}].skills[${j}]`);
    }

    if (
      agent.available !== true ||
      agent.region !== context.region ||
      !isShiftActive(agent.start, agent.end, context.hour) ||
      agent.load >= agent.capacity ||
      !agent.skills.includes(context.skill)
    ) {
      continue;
    }

    const util = agent.load / agent.capacity;
    if (bestId === null || util < bestUtil || (util === bestUtil && agent.id < bestId)) {
      bestId = agent.id;
      bestUtil = util;
    }
  }

  return bestId;
}
