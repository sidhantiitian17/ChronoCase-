// Runtime schemas for every request and response body. Both apps import these.
import { z } from 'zod';
import { ROLES, STATUSES, PRIORITIES, SLA_STATES, REGIONS, AGENCY_TIERS, QUEUES, INTENTS,
  INTENT_SOURCES, ENVELOPE_KINDS, PARTICIPANT_ROLES, VISIBILITY, EVENT_TYPES } from './enums.mjs';

const iso = z.string().datetime({ offset: true });
const email = z.string().email();

export const ErrorBody = z.object({
  error: z.object({ code: z.enum(['BAD_REQUEST', 'UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'CONFLICT']), message: z.string() }),
});

export const LoginInput = z.object({ email });
export const UserPublic = z.object({
  id: z.string(),
  email,
  name: z.string(),
  role: z.enum(ROLES),
  agency: z.object({ id: z.string(), code: z.string(), name: z.string() }).nullable(),
  region: z.enum(REGIONS).nullable(),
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
});

export const PersonRef = z.object({ id: z.string(), name: z.string() });

export const TicketSummary = z.object({
  id: z.number().int(),
  bookingRef: z.string(),
  bookingCaseId: z.string(),
  agency: z.object({ id: z.string(), code: z.string(), name: z.string() }),
  title: z.string(),
  status: z.enum(STATUSES),
  queue: z.enum(QUEUES),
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
});

export const TicketList = z.object({ items: z.array(TicketSummary), total: z.number().int() });

export const AssignInput = z.object({ assigneeId: z.string().nullable(), expectedVersion: z.number().int().optional() });
// Transfer moves the ticket to another queue, optionally to a named agent (null leaves it unassigned there).
// Side-conversation participants never change on transfer.
export const TransferInput = z.object({
  queue: z.enum(QUEUES),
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
  id: z.string(), name: z.string(), region: z.enum(REGIONS), onShift: z.boolean(), openLoad: z.number().int(),
})) });

/** Query views for GET /api/tickets. */
export const TICKET_VIEWS = ['mine', 'queue', 'escalations', 'all'];
export const TicketQuery = z.object({
  view: z.enum(TICKET_VIEWS).default('queue'),
  queue: z.enum(QUEUES).optional(),
  status: z.enum(STATUSES).optional(),
  bookingRef: z.string().optional(),
});
