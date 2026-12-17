// Runtime schemas for every request and response body. Both apps import these.
import { z } from 'zod';
import { ROLES, STATUSES, PRIORITIES, SLA_STATES, AGENCY_TIERS, QUEUE_KINDS, INTENTS,
  INTENT_SOURCES, ENVELOPE_KINDS, PARTICIPANT_ROLES, VISIBILITY, EVENT_TYPES, WEBHOOK_EVENTS } from './enums.mjs';

const iso = z.string().datetime({ offset: true });
const email = z.string().email();
/** Region and queue codes are tenant data (GET /api/org/config): upper-case letters, digits and underscores. */
export const RegionCode = z.string().regex(/^[A-Z][A-Z0-9_]{0,31}$/, 'region code: A-Z, 0-9 and _');
export const QueueCode = z.string().regex(/^[A-Z][A-Z0-9_]{0,31}$/, 'queue code: A-Z, 0-9 and _');
export const Holiday = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), name: z.string().min(1).max(120), provisional: z.boolean().optional() });
/** A working calendar: the SLA reserves every minute of a closed local day (weekend or holiday). */
export const Calendar = z.object({
  name: z.string(), offsetMinutes: z.number().int().min(-720).max(840),
  weekendDays: z.array(z.number().int().min(0).max(6)).max(7), holidays: z.array(Holiday),
});

export const ERROR_CODES = /** @type {const} */ (['BAD_REQUEST', 'UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'CONFLICT',
  'PAYLOAD_TOO_LARGE', 'UNSUPPORTED_MEDIA_TYPE', 'RATE_LIMITED', 'INTERNAL', 'UNAVAILABLE']);
/** Every error: { error: { code, message, requestId? } }. Quote requestId when reporting a problem. */
export const ErrorBody = z.object({
  error: z.object({ code: z.enum(ERROR_CODES), message: z.string(), requestId: z.string().optional() }),
});

export const LoginInput = z.object({ email });
const hex = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
export const Branding = z.object({ productName: z.string(), logoUrl: z.string().nullable(), primaryColor: hex, accentColor: hex });
export const Organization = z.object({ id: z.string(), slug: z.string(), name: z.string(), branding: Branding });
export const UserPublic = z.object({
  id: z.string(),
  email,
  name: z.string(),
  role: z.enum(ROLES),
  agency: z.object({ id: z.string(), code: z.string(), name: z.string() }).nullable(),
  region: RegionCode.nullable(),
  // The tenant and its branding, so the UI never hard-codes a customer's name or colours.
  organization: Organization.optional(),
});
export const LoginOutput = z.object({ token: z.string(), user: UserPublic });

export const IntentRef = z.object({
  code: z.enum(INTENTS),
  source: z.enum(INTENT_SOURCES),
  confidence: z.number().min(0).max(1).nullable(),
});

export const CreateTicketInput = z.object({
  bookingRef: z.string().min(1).max(64),
  title: z.string().min(1).max(200),
  description: z.string().max(5000).default(''),
  priority: z.enum(PRIORITIES).default('NORMAL'),
  intent: z.enum(INTENTS).optional(), // the requester's pick; omitted means the API suggests one
  checkIn: iso.optional(),
  lcd: iso.optional(), // last cancellation deadline
  financePending: z.boolean().default(false),
  dmcPending: z.boolean().default(false),
  agencyId: z.string().optional(), // agents only; requesters always get their own agency
});

export const SlaInfo = z.object({
  state: z.enum(SLA_STATES),
  slackMinutes: z.number().int().nullable(),
  qscore: z.number(),
  deadline: iso.nullable(),
  // H_holiday: minutes of the window on closed regional days or simulated desk outages, and why.
  holidayMinutes: z.number().int().optional(),
  closures: z.array(z.object({ name: z.string(), start: iso, end: iso, minutes: z.number().int() })).optional(),
});

export const PersonRef = z.object({ id: z.string(), name: z.string() });

export const TicketSummary = z.object({
  id: z.number().int(),
  bookingRef: z.string(),
  bookingCaseId: z.string(),
  agency: z.object({ id: z.string(), code: z.string(), name: z.string() }),
  title: z.string(),
  status: z.enum(STATUSES),
  queue: QueueCode,
  priority: z.enum(PRIORITIES),
  assignee: PersonRef.nullable(),
  intent: IntentRef,
  sla: SlaInfo,
  repeatCount: z.number().int(),
  version: z.number().int(),
  createdAt: iso,
  updatedAt: iso,
});

export const TimelineEntry = z.object({
  id: z.string(),
  type: z.enum(EVENT_TYPES),
  at: iso,
  actor: PersonRef.nullable(),
  message: z.string(),
  visibility: z.enum(VISIBILITY),
});

export const Comment = z.object({
  id: z.string(),
  author: PersonRef,
  body: z.string(),
  internal: z.boolean(),
  at: iso,
});

export const Participant = z.object({ email, role: z.enum(PARTICIPANT_ROLES), pinned: z.boolean() });
export const EnvelopeMessage = z.object({
  id: z.string(),
  from: z.string(),
  body: z.string(),
  at: iso,
  deliveredTo: z.array(z.string()),
});
export const Envelope = z.object({
  id: z.string(),
  kind: z.enum(ENVELOPE_KINDS),
  subject: z.string(),
  routingAddress: z.string(),
  participants: z.array(Participant),
  messages: z.array(EnvelopeMessage),
});

/** A requester's satisfaction rating, given once after the ticket is resolved or closed. */
export const CsatInfo = z.object({ score: z.number().int().min(1).max(5), comment: z.string(), createdAt: iso });

export const TicketDetail = TicketSummary.extend({
  description: z.string(),
  checkIn: iso.nullable(),
  lcd: iso.nullable(),
  dependencies: z.object({ financePending: z.boolean(), dmcPending: z.boolean() }).nullable(), // staff only
  routing: z.object({ ruleId: z.string(), reason: z.string() }).nullable(), // staff only, null for requesters
  linked: z.array(z.object({ id: z.number().int(), title: z.string(), status: z.enum(STATUSES), createdAt: iso })),
  timeline: z.array(TimelineEntry), // requesters get PUBLIC entries only
  comments: z.array(Comment), // requesters get non-internal comments only
  envelopes: z.array(Envelope), // empty for requesters
  csat: CsatInfo.nullable().default(null), // the rating, once given
  csatEligible: z.boolean().default(false), // true only for a requester on a resolved or closed, unrated ticket
});

// Lists are paged: `total` counts every match, `nextOffset` is null on the last page. Bulk access goes
// through the streamed CSV export, which has no row cap.
export const TicketList = z.object({ items: z.array(TicketSummary), total: z.number().int(), nextOffset: z.number().int().nullable().optional() });

export const AssignInput = z.object({ assigneeId: z.string().nullable(), expectedVersion: z.number().int().optional() });
// Transfer moves the ticket to another queue, optionally to a named agent (null leaves it unassigned there).
// Side-conversation participants never change on transfer.
export const TransferInput = z.object({
  queue: QueueCode,
  assigneeId: z.string().nullable().optional(),
  reason: z.string().max(500).optional(),
  expectedVersion: z.number().int().optional(),
});
// Workflow dependencies that reserve slack (2h each per the deck). Staff only; requesters never set these.
export const DependenciesInput = z.object({
  financePending: z.boolean().optional(),
  dmcPending: z.boolean().optional(),
  expectedVersion: z.number().int().optional(),
}).refine(v => v.financePending !== undefined || v.dmcPending !== undefined, 'financePending or dmcPending is required');
export const StatusInput = z.object({ to: z.enum(STATUSES), expectedVersion: z.number().int().optional() });
export const EscalateInput = z.object({ reason: z.string().max(500).optional() });
export const IntentInput = z.object({ intent: z.enum(INTENTS) });
export const CommentInput = z.object({ body: z.string().min(1).max(5000), internal: z.boolean().default(false) });

export const OpenEnvelopeInput = z.object({
  kind: z.enum(ENVELOPE_KINDS),
  subject: z.string().min(1).max(200),
  to: z.array(email).min(1),
  cc: z.array(email).default([]),
  body: z.string().min(1).max(5000),
});
export const EnvelopeMessageInput = z.object({ body: z.string().min(1).max(5000) });

export const AgentList = z.object({ items: z.array(z.object({
  id: z.string(), name: z.string(), region: RegionCode, onShift: z.boolean(), openLoad: z.number().int(),
})) });

/** Query views for GET /api/tickets. */
// Problem statement MVP-2 views: triage (unassigned) · my queue · by region · by intent · linked case.
export const TICKET_VIEWS = ['triage', 'mine', 'queue', 'escalations', 'all'];
export const TicketQuery = z.object({
  view: z.enum(TICKET_VIEWS).default('queue'),
  queue: QueueCode.optional(),
  status: z.enum(STATUSES).optional(),
  intent: z.string().regex(/^[A-Z_]+(::[A-Z_]+)?$/).optional(), // L1 (REFUND) or L1::L2
  region: RegionCode.optional(), // the agency's region
  bookingRef: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});

// Demo Simulation drawer (deck: simulated availability/holidays). Works only while the API clock is frozen.
export const SweepResult = z.object({ checked: z.number().int(), slaChanged: z.array(z.number().int()), autoEscalated: z.array(z.number().int()) });
export const DeskOutage = z.object({ id: z.string(), region: RegionCode, name: z.string(), start: iso, end: iso });
export const SimState = z.object({
  now: iso,
  frozen: z.boolean(),
  outages: z.array(DeskOutage),
  calendars: z.record(z.string(), Calendar), // the tenant's calendars, keyed by region code
  // What the caller may do: clock and outages need enabled; reset also needs reset (Lead only).
  controls: z.object({ enabled: z.boolean(), reset: z.boolean() }).optional(),
  sweep: SweepResult.optional(),
});
export const SimClockInput = z.object({ now: iso.optional(), advanceMinutes: z.number().int().min(-10080).max(10080).optional() })
  .refine(v => (v.now === undefined) !== (v.advanceMinutes === undefined), 'give exactly one of now or advanceMinutes');
export const SimOutageInput = z.object({ region: RegionCode, name: z.string().min(1).max(120), start: iso, end: iso })
  .refine(v => Date.parse(v.end) > Date.parse(v.start), 'end must be after start');

// ---- Live updates (GET /api/events, Server-Sent Events) -------------------------------------
/** POST /api/events/ticket: a short-lived token for EventSource, which cannot send headers. */
export const EventsTicket = z.object({ ticket: z.string(), expiresInSeconds: z.number().int().positive() });
/** One SSE message. ticket.changed: refetch that ticket and the lists. refresh: refetch everything (demo clock, reset, outage). */
export const LiveEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ticket.changed'), id: z.number().int(), at: iso, ticketId: z.number().int(), agencyId: z.string(),
    version: z.number().int(), status: z.enum(STATUSES), queue: QueueCode, slaState: z.enum(SLA_STATES),
    reason: z.string() }),
  z.object({ type: z.literal('refresh'), id: z.number().int(), at: iso, reason: z.string() }),
]);
// ---- Tenant configuration (GET /api/org/config) ---------------------------------------------
export const RegionConfig = Calendar.extend({ code: RegionCode });
export const QueueConfig = z.object({ code: QueueCode, name: z.string(), kind: z.enum(QUEUE_KINDS) });
export const OrgConfig = z.object({
  organization: Organization,
  regions: z.array(RegionConfig),
  queues: z.array(QueueConfig), // in display order; SYSTEM queues are always present
});

export const Readiness = z.object({ ok: z.boolean(), checks: z.object({ database: z.boolean(), shuttingDown: z.boolean() }) });

// ---- Macros: canned replies with intent-aware suggestions -------------------------------------
// Placeholders filled when a macro is suggested for a ticket: {{requester.name}}, {{agency.name}},
// {{bookingRef}}, {{agent.name}}, {{ticket.id}}, {{checkIn}}. Unknown placeholders stay as written.
const macroIntent = z.union([z.enum(INTENTS), z.enum(INTENTS.map(i => i.split('::')[0]).filter((f, i, a) => a.indexOf(f) === i))]);
export const MacroInput = z.object({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(5000),
  intents: z.array(macroIntent).max(20).default([]), // full intents or families; empty = general, offered on every ticket
  internal: z.boolean().default(false), // posts as an internal note
});
export const MacroUpdate = MacroInput.partial();
export const Macro = z.object({ id: z.string(), title: z.string(), body: z.string(), intents: z.array(z.string()), internal: z.boolean(),
  usageCount: z.number().int(), updatedAt: iso });
export const MacroList = z.object({ items: z.array(Macro) });
export const MACRO_MATCHES = ['EXACT', 'FAMILY', 'GENERAL'];
export const MacroSuggestion = Macro.extend({ rendered: z.string(), match: z.enum(MACRO_MATCHES) });
export const MacroSuggestions = z.object({ items: z.array(MacroSuggestion) }); // best match first
export const ApplyMacroInput = z.object({ body: z.string().min(1).max(5000).optional(), internal: z.boolean().optional() });

// ---- CSAT ---------------------------------------------------------------------------------------
export const CsatInput = z.object({ score: z.number().int().min(1).max(5), comment: z.string().trim().max(1000).default('') });
export const CsatQuery = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) });
export const CsatInsights = z.object({
  from: iso, to: iso,
  responses: z.number().int(),
  average: z.number().nullable(), // one decimal; null with no responses
  distribution: z.object({ 1: z.number().int(), 2: z.number().int(), 3: z.number().int(), 4: z.number().int(), 5: z.number().int() }),
  byIntent: z.array(z.object({ intent: z.string(), responses: z.number().int(), average: z.number() })), // by intent family
  lowScores: z.array(z.object({ ticketId: z.number().int(), title: z.string(), score: z.number().int(), comment: z.string(), intent: z.string(), at: iso })),
});

// ---- Webhooks -------------------------------------------------------------------------------------
// Each delivery is a POST of WebhookPayload with headers X-ChronoCase-Event, X-ChronoCase-Delivery,
// X-ChronoCase-Timestamp (unix seconds) and X-ChronoCase-Signature: sha256=<hex HMAC of "timestamp.body">.
export const WebhookInput = z.object({ url: z.string().url().max(500), events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).default([...WEBHOOK_EVENTS]) });
export const WebhookUpdate = z.object({ url: z.string().url().max(500).optional(), events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).optional(), active: z.boolean().optional() });
export const DELIVERY_STATUSES = ['PENDING', 'SUCCEEDED', 'FAILED'];
export const WebhookDelivery = z.object({ id: z.string(), event: z.string(), status: z.enum(DELIVERY_STATUSES), attempts: z.number().int(),
  responseStatus: z.number().int().nullable(), error: z.string().nullable(), ticketId: z.number().int().nullable(), createdAt: iso, deliveredAt: iso.nullable() });
export const Webhook = z.object({ id: z.string(), url: z.string(), events: z.array(z.enum(WEBHOOK_EVENTS)), active: z.boolean(), createdAt: iso,
  lastDelivery: WebhookDelivery.nullable() });
export const WebhookList = z.object({ items: z.array(Webhook) });
// The signing secret (field `secret`) is returned only here, once, when the webhook is created.
export const WebhookCreated = z.object({ webhook: Webhook, ['secret']: z.string() });
export const WebhookDeliveries = z.object({ items: z.array(WebhookDelivery) }); // newest first, last 50
export const WebhookPayload = z.object({
  id: z.string(), event: z.enum([...WEBHOOK_EVENTS, 'ping']), occurredAt: iso, organization: z.string(),
  ticket: z.object({ id: z.number().int(), status: z.enum(STATUSES), queue: z.string(), priority: z.enum(PRIORITIES), slaState: z.enum(SLA_STATES),
    intent: z.string(), agency: z.string(), bookingRef: z.string(), version: z.number().int(), reason: z.string() }).nullable(),
});

// ---- Supplier reply links (stretch: supplier portal thread UX) ----------------------------------
// Staff issue one signed, expiring link per pinned supplier recipient of a SUPPLIER side conversation.
// The link opens that one thread with no session; a wrong or expired token is a plain 404.
export const SupplierLink = z.object({ email, role: z.enum(PARTICIPANT_ROLES), token: z.string(), path: z.string() });
export const SupplierLinks = z.object({ envelopeId: z.string(), expiresAt: z.string(), links: z.array(SupplierLink) });
export const SupplierThreadMessage = z.object({ id: z.string(), from: z.string(), body: z.string(), at: z.string(),
  deliveredTo: z.array(z.string()), fromYou: z.boolean() });
export const SupplierThread = z.object({
  subject: z.string(),
  bookingRef: z.string(),
  you: z.object({ email, role: z.enum(PARTICIPANT_ROLES) }),
  replyTo: z.string(), // the thread's routing address: what the supplier's reply is delivered to
  recipients: z.array(z.object({ email, role: z.enum(PARTICIPANT_ROLES) })), // pinned TO/CC, unchanged by transfer
  messages: z.array(SupplierThreadMessage),
  expiresAt: z.string(),
  canReply: z.boolean(), // false when replies are turned off on this deployment or the ticket is closed
});
export const SupplierReplyInput = z.object({ body: z.string().trim().min(1).max(5000) });
