// HTTP routes. All bodies are JSON; all but login need "Authorization: Bearer <token>".
// Errors: 400 bad body, 401 no/invalid token, 403 action not allowed for the role,
// 404 not found or outside the caller's agency, 409 stale version or a transition the flow forbids.
export const API = Object.freeze({
  login: { method: 'POST', path: '/api/auth/login' }, // LoginInput -> LoginOutput
  me: { method: 'GET', path: '/api/me' }, // -> UserPublic
  listTickets: { method: 'GET', path: '/api/tickets' }, // TicketQuery -> TicketList
  createTicket: { method: 'POST', path: '/api/tickets' }, // CreateTicketInput -> TicketDetail (201)
  getTicket: { method: 'GET', path: '/api/tickets/:id' }, // -> TicketDetail
  escalate: { method: 'POST', path: '/api/tickets/:id/escalate' }, // EscalateInput -> TicketDetail (idempotent)
  claim: { method: 'POST', path: '/api/tickets/:id/claim' }, // -> TicketDetail (Escalation Manager)
  assign: { method: 'POST', path: '/api/tickets/:id/assign' }, // AssignInput -> TicketDetail (null unassigns)
  transfer: { method: 'POST', path: '/api/tickets/:id/transfer' }, // TransferInput -> TicketDetail (queue change, TRANSFERRED event)
  dependencies: { method: 'POST', path: '/api/tickets/:id/dependencies' }, // DependenciesInput -> TicketDetail (recomputes SLA)
  status: { method: 'POST', path: '/api/tickets/:id/status' }, // StatusInput -> TicketDetail
  intent: { method: 'POST', path: '/api/tickets/:id/intent' }, // IntentInput -> TicketDetail (manual override)
  comment: { method: 'POST', path: '/api/tickets/:id/comments' }, // CommentInput -> TicketDetail
  openEnvelope: { method: 'POST', path: '/api/tickets/:id/envelopes' }, // OpenEnvelopeInput -> TicketDetail
  envelopeMessage: { method: 'POST', path: '/api/envelopes/:id/messages' }, // EnvelopeMessageInput -> TicketDetail
  supplierLinks: { method: 'POST', path: '/api/envelopes/:id/supplier-links' }, // -> SupplierLinks (envelope:write; SUPPLIER threads only)
  supplierThread: { method: 'GET', path: '/api/supplier/threads/:token' }, // -> SupplierThread (no session: the token is the key; bad or expired -> 404)
  supplierReply: { method: 'POST', path: '/api/supplier/threads/:token/messages' }, // SupplierReplyInput -> SupplierThread (201; 403 when replies are off)
  simState: { method: 'GET', path: '/api/sim' }, // -> SimState (staff)
  simClock: { method: 'POST', path: '/api/sim/clock' }, // SimClockInput -> SimState (runs the SLA sweep)
  simOutage: { method: 'POST', path: '/api/sim/outages' }, // SimOutageInput -> SimState (runs the SLA sweep)
  simReset: { method: 'POST', path: '/api/sim/reset' }, // -> SimState (re-seeds the demo data, resets clock and outages)
  slaSweep: { method: 'POST', path: '/api/ops/sla-sweep' }, // -> SweepResult (staff; the server also sweeps every minute)
  agents: { method: 'GET', path: '/api/agents' }, // -> AgentList (staff only)
  health: { method: 'GET', path: '/api/health' }, // liveness: the process is up
  orgConfig: { method: 'GET', path: '/api/org/config' }, // -> OrgConfig (the tenant's branding, regions with calendars, and queues)
  ready: { method: 'GET', path: '/api/ready' }, // -> Readiness (503 while the database is unreachable or the server is stopping)
  eventsTicket: { method: 'POST', path: '/api/events/ticket' }, // -> EventsTicket (60 s token for EventSource)
  events: { method: 'GET', path: '/api/events' }, // text/event-stream of LiveEvent; ?ticket= or Authorization header
  // Macros (canned replies). Staff use them; the Lead manages them.
  macros: { method: 'GET', path: '/api/macros' }, // -> MacroList (staff)
  createMacro: { method: 'POST', path: '/api/macros' }, // MacroInput -> Macro (201, Lead)
  updateMacro: { method: 'POST', path: '/api/macros/:id' }, // MacroUpdate -> Macro (Lead)
  deleteMacro: { method: 'DELETE', path: '/api/macros/:id' }, // -> 204 (Lead)
  ticketMacros: { method: 'GET', path: '/api/tickets/:id/macros' }, // -> MacroSuggestions (staff; filled in for the ticket, best match first)
  applyMacro: { method: 'POST', path: '/api/tickets/:id/macros/:macroId/apply' }, // ApplyMacroInput -> TicketDetail (posts the reply)
  // CSAT: the requester rates a resolved or closed ticket once.
  csat: { method: 'POST', path: '/api/tickets/:id/csat' }, // CsatInput -> TicketDetail (409 if rated already or not resolved)
  csatInsights: { method: 'GET', path: '/api/insights/csat' }, // CsatQuery -> CsatInsights (Lead and Escalation Manager)
  // Webhooks: signed POSTs on ticket.created and ticket.updated (Lead only).
  webhooks: { method: 'GET', path: '/api/webhooks' }, // -> WebhookList
  createWebhook: { method: 'POST', path: '/api/webhooks' }, // WebhookInput -> WebhookCreated (201; the secret is shown once)
  updateWebhook: { method: 'POST', path: '/api/webhooks/:id' }, // WebhookUpdate -> Webhook
  deleteWebhook: { method: 'DELETE', path: '/api/webhooks/:id' }, // -> 204
  webhookDeliveries: { method: 'GET', path: '/api/webhooks/:id/deliveries' }, // -> WebhookDeliveries
  testWebhook: { method: 'POST', path: '/api/webhooks/:id/test' }, // -> WebhookDelivery (sends a ping and waits for it)
});
