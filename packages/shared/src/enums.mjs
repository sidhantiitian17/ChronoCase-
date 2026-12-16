// Enumerations shared by the API and the web app. Values are stable strings.

export const ROLES = /** @type {const} */ (['REQUESTER', 'AGENT', 'ESCALATION_MANAGER', 'LEAD']);
export const STATUSES = /** @type {const} */ (['NEW', 'OPEN', 'PENDING', 'ESCALATED', 'RESOLVED', 'CLOSED']);
export const PRIORITIES = /** @type {const} */ (['LOW', 'NORMAL', 'HIGH', 'URGENT']);
export const SLA_STATES = /** @type {const} */ (['HEALTHY', 'AT_RISK', 'BREACHED']);
export const AGENCY_TIERS = /** @type {const} */ (['PLATINUM', 'GOLD', 'SILVER', 'BRONZE']);
/**
 * Workflow queues every tenant has. A tenant's own team queues (per region, per desk) and its regions are
 * data: read them from GET /api/org/config, never from code.
 */
export const SYSTEM_QUEUES = /** @type {const} */ (['TRIAGE', 'FINANCE', 'ESCALATIONS']);
export const QUEUE_KINDS = /** @type {const} */ (['SYSTEM', 'TEAM']);
export const INTENT_SOURCES = /** @type {const} */ (['SELECTED', 'SUGGESTED', 'OVERRIDE']);
export const ENVELOPE_KINDS = /** @type {const} */ (['SUPPLIER', 'AGENCY']);
export const PARTICIPANT_ROLES = /** @type {const} */ (['TO', 'CC']);
export const VISIBILITY = /** @type {const} */ (['PUBLIC', 'INTERNAL']);

/** Two-level intents: FAMILY::SUBTYPE. The deck names the four families; subtypes are ours. */
export const INTENTS = /** @type {const} */ ([
  'REFUND::STATUS',
  'REFUND::PARTIAL',
  'REFUND::SUPPLIER_PENALTY_WAIVER',
  'AMENDMENT::DATE_CHANGE',
  'AMENDMENT::NAME_CHANGE',
  'AMENDMENT::SPECIAL_REQUEST',
  'VOUCHER_CHECKIN::NOT_FOUND',
  'VOUCHER_CHECKIN::CHECKIN_DENIED',
  'TECH_ISSUE::XML_SYNC',
  'TECH_ISSUE::PORTAL_ERROR',
]);

/** Tier rank used by the Q-score: 25 x (4 - rank). */
export const TIER_RANK = Object.freeze({ PLATINUM: 1, GOLD: 2, SILVER: 3, BRONZE: 4 });

/** Case event types written to the append-only timeline. */
export const EVENT_TYPES = /** @type {const} */ ([
  'CREATED',
  'LINKED',
  'ROUTED',
  'STATUS_CHANGED',
  'ASSIGNED',
  'UNASSIGNED',
  'TRANSFERRED',
  'DEPENDENCY_CHANGED',
  'ESCALATED',
  'CLAIMED',
  'INTENT_CHANGED',
  'COMMENT_ADDED',
  'ENVELOPE_OPENED',
  'ENVELOPE_MESSAGE',
  'SLA_CHANGED',
  'CSAT_SUBMITTED',
]);

/** Ticket events a webhook can subscribe to. */
export const WEBHOOK_EVENTS = /** @type {const} */ (['ticket.created', 'ticket.updated']);
