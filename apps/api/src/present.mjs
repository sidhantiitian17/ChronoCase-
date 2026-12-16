// Turns database rows into the shared response shapes, filtered for the viewer's role.
import { computeSla, deadlineOf, AGENCY_WITH_CALENDAR } from './sla.mjs';

export const TICKET_INCLUDE = {
  agency: { include: AGENCY_WITH_CALENDAR },
  assignee: true,
  bookingCase: { include: { tickets: { select: { id: true, title: true, status: true, createdAt: true }, orderBy: { id: 'asc' } } } },
};

export const DETAIL_INCLUDE = {
  ...TICKET_INCLUDE,
  comments: { include: { author: true }, orderBy: { createdAt: 'asc' } },
  events: { include: { actor: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  envelopes: {
    include: { participants: { orderBy: { email: 'asc' } }, messages: { orderBy: { createdAt: 'asc' } } },
    orderBy: { createdAt: 'asc' },
  },
  csat: true,
};

const iso = d => (d ? new Date(d).toISOString() : null);
const person = u => (u ? { id: u.id, name: u.name } : null);

export function summary(ticket, now) {
  const repeatCount = ticket.bookingCase.tickets.length;
  const sla = computeSla({ now, bookingCase: ticket.bookingCase, ticket, agency: ticket.agency, repeatCount });
  return {
    id: ticket.id,
    bookingRef: ticket.bookingCase.bookingRef,
    bookingCaseId: ticket.bookingCaseId,
    agency: { id: ticket.agency.id, code: ticket.agency.code, name: ticket.agency.name },
    title: ticket.title,
    status: ticket.status,
    queue: ticket.queue,
    priority: ticket.priority,
    assignee: person(ticket.assignee),
    intent: { code: ticket.intent, source: ticket.intentSource, confidence: ticket.intentConfidence },
    sla: {
      state: sla.slaState, slackMinutes: sla.slackMinutes, qscore: sla.qscore, deadline: iso(deadlineOf(ticket.bookingCase)),
      holidayMinutes: sla.holidayMinutes, closures: sla.closures.map(c => ({ name: c.name, start: c.start, end: c.end, minutes: c.minutes })),
    },
    repeatCount,
    version: ticket.version,
    createdAt: iso(ticket.createdAt),
    updatedAt: iso(ticket.updatedAt),
  };
}

export function detail(ticket, viewer, now) {
  const staff = viewer.role !== 'REQUESTER';
  return {
    ...summary(ticket, now),
    description: ticket.description,
    checkIn: iso(ticket.bookingCase.checkIn),
    lcd: iso(ticket.bookingCase.lcd),
    dependencies: staff ? { financePending: ticket.financePending, dmcPending: ticket.dmcPending } : null,
    routing: staff && ticket.routingRuleId ? { ruleId: ticket.routingRuleId, reason: ticket.routingAuditReason ?? '' } : null,
    linked: ticket.bookingCase.tickets
      .filter(t => t.id !== ticket.id)
      .map(t => ({ id: t.id, title: t.title, status: t.status, createdAt: iso(t.createdAt) })),
    timeline: ticket.events
      .filter(e => staff || e.visibility === 'PUBLIC')
      .map(e => ({ id: e.id, type: e.type, at: iso(e.createdAt), actor: person(e.actor), message: e.message, visibility: e.visibility })),
    comments: ticket.comments
      .filter(c => staff || !c.internal)
      .map(c => ({ id: c.id, author: person(c.author), body: c.body, internal: c.internal, at: iso(c.createdAt) })),
    envelopes: staff ? ticket.envelopes.map(envelope) : [],
    csat: ticket.csat ? { score: ticket.csat.score, comment: ticket.csat.comment, createdAt: iso(ticket.csat.createdAt) } : null,
    csatEligible: !staff && ['RESOLVED', 'CLOSED'].includes(ticket.status) && !ticket.csat,
  };
}

export const routingAddress = token => `env-${token}@ops.tbo.com`;

function envelope(e) {
  return {
    id: e.id,
    kind: e.kind,
    subject: e.subject,
    routingAddress: routingAddress(e.routingToken),
    participants: e.participants.map(p => ({ email: p.email, role: p.role, pinned: p.isPinned })),
    messages: e.messages.map(m => ({ id: m.id, from: m.fromEmail, body: m.body, at: iso(m.createdAt), deliveredTo: m.deliveredToList })),
  };
}

export function userPublic(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    agency: user.agency ? { id: user.agency.id, code: user.agency.code, name: user.agency.name } : null,
    region: user.region ?? null,
    ...(user.organization && { organization: organizationPublic(user.organization) }),
  };
}

export const organizationPublic = org => ({
  id: org.id, slug: org.slug, name: org.name,
  branding: { productName: org.productName, logoUrl: org.logoUrl ?? null, primaryColor: org.primaryColor, accentColor: org.accentColor },
});
