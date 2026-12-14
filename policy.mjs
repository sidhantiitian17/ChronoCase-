/**
 * Pure domain policy, RBAC, local semantic taxonomy, Q-score & SLA evaluation,
 * domain.mjs integration, and CSV formula-injection protection.
 */

import { assessCase, normalizeTboh, routeCase } from './domain.mjs';

const MS_PER_HOUR = 3_600_000;

export const BOOKING_REFUND_CAP_CENTS = 100_000;

export const ROLES = Object.freeze({
  REQUESTER: 'requester',
  AGENT: 'agent',
  EM: 'em',
  LEAD: 'lead',
  FINANCE: 'finance',
});

export const PRIORITIES = Object.freeze(['URGENT', 'HIGH', 'NORMAL', 'LOW']);
export const STATUSES = Object.freeze([
  'OPEN',
  'IN_PROGRESS',
  'PENDING_FINANCE',
  'ON_HOLD',
  'ESCALATED',
  'RETURNED',
  'RESOLVED',
  'CLOSED',
]);
export const REGIONS = Object.freeze(['UAE', 'KSA', 'UK', 'APAC', 'MENA', 'EMEA']);
export const AGENCIES = Object.freeze(['DXB', 'LON', 'SIN', 'RUH']);

export const USERS = Object.freeze({
  dxb: Object.freeze({ user: 'dxb', role: ROLES.REQUESTER, agency: 'DXB', region: 'UAE', displayName: 'DXB Agency Desk' }),
  lon: Object.freeze({ user: 'lon', role: ROLES.REQUESTER, agency: 'LON', region: 'UK', displayName: 'LON Agency Desk' }),
  tariq: Object.freeze({ user: 'tariq', role: ROLES.AGENT, agency: null, region: 'UAE', displayName: 'Tariq (Ops Agent)' }),
  elena: Object.freeze({ user: 'elena', role: ROLES.AGENT, agency: null, region: 'EMEA', displayName: 'Elena (Ops Agent)' }),
  priya: Object.freeze({ user: 'priya', role: ROLES.EM, agency: null, region: 'APAC', displayName: 'Priya (Escalation Mgr)' }),
  vikram: Object.freeze({ user: 'vikram', role: ROLES.LEAD, agency: null, region: 'APAC', displayName: 'Vikram (Queue Lead)' }),
  finance: Object.freeze({ user: 'finance', role: ROLES.FINANCE, agency: null, region: 'EMEA', displayName: 'Finance Approver' }),
});

const INTERNAL_ROLES = new Set([ROLES.AGENT, ROLES.EM, ROLES.LEAD, ROLES.FINANCE]);
const ASSIGNABLE_ROLES = new Set([ROLES.AGENT, ROLES.EM, ROLES.FINANCE]);
const SUPPLIER_CONTACT_ROLES = new Set(['HOTEL', 'SUPPLIER', 'DMC', 'INTERNAL', 'OPS', 'FINANCE']);

const ACTION_ROLES = Object.freeze({
  create: new Set([ROLES.REQUESTER, ROLES.AGENT, ROLES.EM]),
  assign: new Set([ROLES.AGENT, ROLES.EM]),
  transfer: new Set([ROLES.AGENT, ROLES.EM, ROLES.FINANCE]),
  hold: new Set([ROLES.AGENT, ROLES.EM, ROLES.FINANCE]),
  return: new Set([ROLES.AGENT, ROLES.EM, ROLES.FINANCE]),
  status: new Set([ROLES.AGENT, ROLES.EM, ROLES.FINANCE]),
  intent: new Set([ROLES.AGENT, ROLES.EM]),
  comment: new Set([ROLES.REQUESTER, ROLES.AGENT, ROLES.EM, ROLES.FINANCE]),
  thread: new Set([ROLES.AGENT, ROLES.EM, ROLES.FINANCE]),
  reply: new Set([ROLES.AGENT, ROLES.EM, ROLES.FINANCE]),
  escalate: new Set([ROLES.AGENT, ROLES.EM]),
  claim: new Set([ROLES.AGENT, ROLES.EM, ROLES.FINANCE]),
  simulate: new Set([ROLES.AGENT, ROLES.EM, ROLES.FINANCE]),
  refund: new Set([ROLES.AGENT, ROLES.EM, ROLES.FINANCE]),
  approve: new Set([ROLES.FINANCE]),
  execute: new Set([ROLES.FINANCE]),
});

const PRIORITY_ALIASES = Object.freeze({
  URGENT: 'URGENT',
  P0: 'URGENT',
  CRITICAL: 'URGENT',
  HIGH: 'HIGH',
  P1: 'HIGH',
  NORMAL: 'NORMAL',
  P2: 'NORMAL',
  LOW: 'LOW',
  P3: 'LOW',
});

const DOMAIN_PRIORITY_MAP = Object.freeze({
  URGENT: { domainPriority: 'urgent', tier: 1 },
  HIGH: { domainPriority: 'high', tier: 2 },
  NORMAL: { domainPriority: 'normal', tier: 3 },
  LOW: { domainPriority: 'low', tier: 4 },
});

const STATUS_ALIASES = Object.freeze({
  OPEN: 'OPEN',
  IN_PROGRESS: 'IN_PROGRESS',
  PENDING_FINANCE: 'PENDING_FINANCE',
  ON_HOLD: 'ON_HOLD',
  HOLD: 'ON_HOLD',
  ESCALATED: 'ESCALATED',
  RETURNED: 'RETURNED',
  RESOLVED: 'RESOLVED',
  CLOSED: 'CLOSED',
});

const AGENT_SKILLS = Object.freeze([
  'REFUND',
  'AMENDMENT',
  'CANCELLATION',
  'VOUCHER',
  'BILLING',
  'XML_SYNC',
  'INQUIRY',
  'TRANSFER',
  'ESCALATION',
]);

export function isInternalRole(role) {
  return INTERNAL_ROLES.has(role);
}

export function isAssignableRole(role) {
  return ASSIGNABLE_ROLES.has(role);
}

export function getUserProfile(username) {
  if (typeof username !== 'string') return null;
  const key = username.trim().toLowerCase();
  return Object.hasOwn(USERS, key) ? USERS[key] : null;
}

export function isEscalatedTicket(ticket) {
  if (!ticket) return false;
  return ticket.status === 'ESCALATED' || ticket.queue === 'ESCALATIONS';
}

export function authorizeAction(user, action, ticket = null, payload = {}) {
  if (!user || !user.role) {
    return { ok: false, status: 401, error: 'Authentication required' };
  }
  const allowedRoles = ACTION_ROLES[action];
  if (!allowedRoles) {
    return { ok: false, status: 400, error: `Unknown action: ${String(action)}` };
  }
  if (!allowedRoles.has(user.role)) {
    return { ok: false, status: 403, error: `Role "${user.role}" cannot perform "${action}"` };
  }
  if (ticket && user.role === ROLES.REQUESTER && ticket.agency !== user.agency) {
    return { ok: false, status: 403, error: 'Cross-agency access denied' };
  }
  if (action === 'claim' && isEscalatedTicket(ticket) && user.role !== ROLES.EM) {
    return { ok: false, status: 403, error: 'Only Escalation Manager (em) can claim escalated tickets' };
  }
  if (action === 'comment') {
    const kind = typeof payload.kind === 'string' ? payload.kind.trim().toLowerCase() : 'public';
    if (kind !== 'internal' && kind !== 'public') {
      return { ok: false, status: 400, error: 'Comment kind must be internal or public' };
    }
    if (kind === 'internal' && user.role === ROLES.REQUESTER) {
      return { ok: false, status: 403, error: 'Requesters cannot post internal comments' };
    }
  }
  return { ok: true };
}

/**
 * Compute numeric contacts count, hiding supplier/internal contacts from requesters.
 */
export function countScopedContacts(contactsRaw, role = null) {
  let parsed = contactsRaw;
  if (typeof contactsRaw === 'string') {
    try {
      parsed = JSON.parse(contactsRaw);
    } catch {
      return 0;
    }
  }
  if (typeof parsed === 'number') {
    return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : 0;
  }
  if (!Array.isArray(parsed)) return 0;
  if (role === ROLES.REQUESTER) {
    return parsed.filter((c) => {
      const cRole = typeof c?.role === 'string' ? c.role.trim().toUpperCase() : 'AGENCY';
      return !SUPPLIER_CONTACT_ROLES.has(cRole);
    }).length;
  }
  return parsed.length;
}

const TAXONOMY_RULES = [
  {
    intent: 'XML_SYNC',
    theme: 'Hotelbeds XML',
    bug: 'PROD-BUG-409',
    keywords: ['hotelbeds', 'xml', 'mapping', 'rate push', 'sync', 'timeout', 'availability mismatch', 'prod-bug-409'],
    baseConfidence: 0.93,
  },
  {
    intent: 'REFUND',
    theme: 'Refund Processing',
    bug: null,
    keywords: ['refund', 'duplicate charge', 'overcharge', 'credit note', 'reimburse', 'chargeback', 'money back'],
    baseConfidence: 0.91,
  },
  {
    intent: 'AMENDMENT',
    theme: 'Date Amendment',
    bug: null,
    keywords: ['amend', 'amendment', 'modify', 'reschedule', 'date change', 'guest name', 'room type', 'extend'],
    baseConfidence: 0.88,
  },
  {
    intent: 'CANCELLATION',
    theme: 'Late Cancellation',
    bug: null,
    keywords: ['cancel', 'cancellation', 'no-show', 'waiver', 'lcd', 'penalty'],
    baseConfidence: 0.87,
  },
  {
    intent: 'VOUCHER',
    theme: 'Voucher Issuance',
    bug: null,
    keywords: ['voucher', 'confirmation', 'hcn', 'hotel confirmation', 'reissue'],
    baseConfidence: 0.86,
  },
  {
    intent: 'BILLING',
    theme: 'Invoice & Settlement',
    bug: null,
    keywords: ['invoice', 'settlement', 'finance', 'ledger', 'payout', 'vat'],
    baseConfidence: 0.84,
  },
];

/**
 * Local semantic fallback taxonomy classifier (deterministic, offline).
 */
export function classifyIntent(title = '', description = '', explicitIntent = null) {
  const haystack = `${title} ${description}`.toLowerCase();
  let bestMatch = null;
  let bestHits = 0;

  for (const rule of TAXONOMY_RULES) {
    let hits = 0;
    for (const kw of rule.keywords) {
      if (haystack.includes(kw)) hits += 1;
    }
    if (hits > bestHits) {
      bestHits = hits;
      bestMatch = rule;
    }
  }

  const normalizedExplicit =
    typeof explicitIntent === 'string' && explicitIntent.trim() && explicitIntent.trim().toUpperCase() !== 'AUTO'
      ? explicitIntent.trim().toUpperCase()
      : null;

  if (normalizedExplicit) {
    const matchedRule = TAXONOMY_RULES.find((r) => r.intent === normalizedExplicit);
    const theme = bestMatch?.theme ?? matchedRule?.theme ?? 'General Operations';
    const bug = bestMatch?.bug ?? matchedRule?.bug ?? null;
    const confidence = bestHits > 0 ? Math.min(0.99, 0.88 + bestHits * 0.03) : 0.85;
    return { intent: normalizedExplicit, confidence: Number(confidence.toFixed(2)), theme, bug };
  }

  if (bestMatch) {
    const confidence = Math.min(0.98, bestMatch.baseConfidence + (bestHits - 1) * 0.02);
    return {
      intent: bestMatch.intent,
      confidence: Number(confidence.toFixed(2)),
      theme: bestMatch.theme,
      bug: bestMatch.bug,
    };
  }

  return {
    intent: 'INQUIRY',
    confidence: 0.62,
    theme: 'General Operations',
    bug: null,
  };
}

function toDomainPriorityMeta(priority) {
  const normalized = PRIORITY_ALIASES[String(priority || 'NORMAL').trim().toUpperCase()] ?? 'NORMAL';
  return DOMAIN_PRIORITY_MAP[normalized] ?? DOMAIN_PRIORITY_MAP.NORMAL;
}

export function evaluateTicketMetrics(ticket, nowMs, simOptions = null) {
  const hoursOffset = Number(simOptions?.hours ?? 0);
  if (!Number.isFinite(hoursOffset) || hoursOffset < -720 || hoursOffset > 720) {
    throw new RangeError('hours must be a finite number between -720 and 720');
  }
  const simNowMs = nowMs + hoursOffset * MS_PER_HOUR;

  const blackoutIntervals = Array.isArray(ticket.blackoutIntervals) ? [...ticket.blackoutIntervals] : [];
  if (simOptions?.holiday) {
    blackoutIntervals.push({
      start: new Date(simNowMs).toISOString(),
      end: new Date(simNowMs + 4 * MS_PER_HOUR).toISOString(),
    });
  }
  const dependencies = Array.isArray(ticket.dependencies) ? [...ticket.dependencies] : [];
  if (simOptions && simOptions.available === false && !dependencies.includes('dmc')) {
    dependencies.push('dmc');
  }

  const { domainPriority, tier } = toDomainPriorityMeta(ticket.priority);
  const contacts = countScopedContacts(ticket.contacts ?? ticket.contacts_json);
  const assessment = assessCase(
    {
      id: ticket.id,
      lcd: ticket.lcd,
      checkin: ticket.checkin,
      priority: domainPriority,
      dependencies,
      blackoutIntervals,
      tier,
      contacts,
    },
    simNowMs
  );

  const slack = Number(assessment.slack.slackHours.toFixed(2));
  const status = String(ticket.status || 'OPEN').toUpperCase();
  let sla = assessment.risk.status.toUpperCase();
  if (status === 'CLOSED' || status === 'RESOLVED') {
    sla = 'MET';
  } else if (status === 'ON_HOLD') {
    sla = 'PAUSED';
  }

  const score =
    status === 'CLOSED' || status === 'RESOLVED' ? 0 : Math.max(0, Math.round(assessment.qscore));

  const reasonParts = [];
  if (sla === 'BREACHED') reasonParts.push(`SLA breached (${slack}h slack)`);
  else if (sla === 'AT_RISK') reasonParts.push(`Critical slack ${slack}h`);
  else reasonParts.push(`${slack}h slack remaining`);
  if (status === 'PENDING_FINANCE') reasonParts.push('finance approval pending');
  if (ticket.bug) reasonParts.push(ticket.bug);

  return {
    slack,
    sla,
    score,
    autoEM: Boolean(assessment.risk.autoEM),
    reason: ticket.reasonOverride || reasonParts.join('; '),
  };
}

/**
 * Route a newly created case using domain.mjs normalizeTboh & routeCase,
 * applying the automatic Tariq UAE -> R104 rule.
 */
export function routeNewCase({ region, priority, intent, agentLoads = {} }, nowMs) {
  const { domainPriority } = toDomainPriorityMeta(priority);
  const agentsProfile = Object.values(USERS).filter((u) => u.role === ROLES.AGENT);
  const maxLoad = agentsProfile.reduce((m, u) => Math.max(m, Number(agentLoads[u.user] ?? 0)), 0);
  const capacity = Math.max(1000, maxLoad + 100);

  const normalizedTboh = normalizeTboh(
    agentsProfile.map((u) => ({
      id: u.user,
      tboh: Number(agentLoads[u.user] ?? 0),
      capacity,
    })),
    { method: 'capacity' }
  );

  const agents = agentsProfile.map((u) => {
    const load = Number(agentLoads[u.user] ?? 0);
    return {
      id: u.user,
      region: u.region,
      available: true,
      onShift: true,
      skills: AGENT_SKILLS,
      load,
      tboh: load,
      capacity,
      maxTboh: capacity,
    };
  });

  const routing = routeCase(
    {
      region,
      priority: domainPriority,
      requiredSkills: [intent],
      now: nowMs,
    },
    agents,
    { now: nowMs }
  );

  const isUae = typeof region === 'string' && region.trim().toUpperCase() === 'UAE';
  if (isUae && routing.assignedAgentId === 'tariq') {
    return {
      owner: 'tariq',
      queue: 'R104',
      routing,
      normalizedTboh,
    };
  }

  const defaultQueue = intent === 'REFUND' ? 'REFUNDS' : intent === 'XML_SYNC' ? 'XML_TECH' : 'L1_OPS';
  return {
    owner: routing.assignedAgentId ?? null,
    queue: defaultQueue,
    routing,
    normalizedTboh,
  };
}

export function normalizePriority(value) {
  if (typeof value !== 'string') throw new TypeError('Priority must be a string');
  const upper = value.trim().toUpperCase();
  if (!Object.hasOwn(PRIORITY_ALIASES, upper)) {
    throw new RangeError(`Invalid priority "${value}". Expected one of: ${PRIORITIES.join(', ')}`);
  }
  return PRIORITY_ALIASES[upper];
}

export function normalizeStatus(value) {
  if (typeof value !== 'string') throw new TypeError('Status must be a string');
  const upper = value.trim().toUpperCase();
  if (!Object.hasOwn(STATUS_ALIASES, upper)) {
    throw new RangeError(`Invalid status "${value}". Expected one of: ${STATUSES.join(', ')}`);
  }
  return STATUS_ALIASES[upper];
}

export function validatePositiveInt(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive safe integer`);
  }
  return value;
}

export function parsePositiveIntId(value, label) {
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value.trim())) {
    return validatePositiveInt(Number(value.trim()), label);
  }
  return validatePositiveInt(value, label);
}

/**
 * Neutralize spreadsheet formula injection and apply RFC 4180 CSV escaping.
 */
export function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  let str = typeof value === 'string' ? value : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}
