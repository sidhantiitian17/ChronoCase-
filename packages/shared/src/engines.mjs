// Contract for the engine routes (linking, intent suggestion, insights, digest, export).
// Served by packages/engines, mounted into apps/api. Same error shape and status codes as api.mjs.
import { z } from 'zod';
import { INTENTS } from './enums.mjs';

const iso = z.string().datetime({ offset: true });

export const ENGINE_API = Object.freeze({
  engineHealth: { method: 'GET', path: '/api/engines/health' }, // -> EngineHealth (any signed-in user)
  suggestIntent: { method: 'POST', path: '/api/intent/suggest' }, // SuggestIntentInput -> IntentSuggestion (ticket:create)
  linkPreview: { method: 'POST', path: '/api/link/preview' }, // LinkPreviewInput -> LinkResult (ticket:create; requester = own agency)
  ticketLinks: { method: 'GET', path: '/api/tickets/:id/links' }, // -> TicketLinks (staff)
  digest: { method: 'GET', path: '/api/tickets/:id/digest' }, // -> Digest (staff)
  intentFromConversation: { method: 'GET', path: '/api/tickets/:id/intent-suggestion' }, // -> IntentSuggestion + { ticketId, current, changed, sources } (staff)
  themes: { method: 'GET', path: '/api/insights/themes' }, // ThemesQuery -> ThemesReport (report:read)
  exportTickets: { method: 'GET', path: '/api/export/tickets.csv' }, // ExportQuery -> text/csv stream, uncapped (export:read)
});

export const EngineHealth = z.object({
  embedder: z.object({
    name: z.enum(['fastembed', 'hash-ngram']),
    model: z.string(),
    fallbackReason: z.string().nullable(),
    // forced (CHRONOCASE_EMBEDDER=hash) | loading | downloading (fallback answers meanwhile) | ready | failed | test
    state: z.enum(['forced', 'loading', 'downloading', 'ready', 'failed', 'test', 'idle']),
  }),
  bands: z.object({ auto: z.number(), suggest: z.number() }),
  linkWindowDays: z.number().int(),
});

export const SuggestIntentInput = z.object({ title: z.string().max(200).default(''), description: z.string().max(5000).default('') });
export const IntentSuggestion = z.object({
  code: z.enum(INTENTS),
  family: z.string(),
  confidence: z.number().min(0).max(1),
  method: z.enum(['RULE', 'PROTOTYPE', 'HYBRID']),
  alternatives: z.array(z.object({ code: z.enum(INTENTS) }).passthrough()),
  explanation: z.string(),
});

export const LinkPreviewInput = z.object({
  bookingRef: z.string().max(64).optional(),
  title: z.string().max(200).default(''),
  description: z.string().max(5000).default(''),
  intent: z.enum(INTENTS).optional(),
  agencyId: z.string().optional(), // staff only; requesters always use their own agency
});

export const LinkSuggestion = z.object({
  ticketId: z.number().int(),
  bookingCaseId: z.string().nullable(),
  bookingRef: z.string().nullable(),
  title: z.string(),
  score: z.number(),
});

export const LinkResult = z.object({
  bookingRef: z.string().nullable(),
  linkType: z.enum(['EXACT_REF', 'AUTO_SIMILAR', 'NEW']),
  bookingCaseId: z.string().nullable(),
  provisional: z.boolean(),
  score: z.number().nullable(),
  linkedTicketIds: z.array(z.number().int()),
  suggestions: z.array(LinkSuggestion),
  backend: z.string().nullable(),
});

export const TicketLinks = z.object({
  ticketId: z.number().int(),
  bookingRef: z.string(),
  linked: z.array(z.object({ id: z.number().int(), title: z.string(), status: z.string(), intent: z.string(), createdAt: iso })),
  suggestions: z.array(LinkSuggestion), // similar same-agency tickets on other bookings (14 days), for a manual link
});

export const Digest = z.object({ ticketId: z.number().int(), bullets: z.array(z.string()).length(3) });

export const ThemesQuery = z.object({ weekEnding: iso.optional(), limit: z.coerce.number().int().min(1).max(20).default(8) });
export const Theme = z.object({
  key: z.string(),
  label: z.string(),
  intent: z.string(),
  family: z.string(),
  terms: z.array(z.string()),
  count: z.number().int(),
  lastWeek: z.number().int(),
  wow: z.number().int().nullable(), // percent change vs last week; null when last week had none
  trend: z.enum(['UP', 'DOWN', 'FLAT', 'NEW']),
  examples: z.array(z.object({ id: z.number().int(), title: z.string(), bookingRef: z.string().nullable(), createdAt: iso })),
  bug: z.object({ id: z.string(), title: z.string(), score: z.number() }).nullable(), // suggested product/bug link
});
export const ThemesReport = z.object({ weekStart: iso, weekEnd: iso, backend: z.string(), total: z.number().int(), themes: z.array(Theme) });

export const ExportQuery = z.object({
  from: iso.optional(),
  to: iso.optional(),
  status: z.string().optional(),
});
/** CSV columns of /api/export/tickets.csv, in order. */
export const EXPORT_COLUMNS = Object.freeze(['id', 'booking_ref', 'agency_code', 'title', 'status', 'priority', 'queue',
  'intent', 'intent_source', 'sla_state', 'slack_minutes', 'qscore', 'assignee', 'created_at', 'updated_at']);
