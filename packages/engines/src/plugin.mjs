// Engine routes, mounted into apps/api:  await registerEngines(app, { prisma, clock, jwtSecret })
// Auth and error shapes match apps/api: Bearer JWT (jose HS256), { error: { code, message } },
// 401 no token, 403 role not allowed, 404 ticket missing or outside the requester's agency.
import { jwtVerify } from 'jose';
import {
  can, normalizeBookingRef, LINK_WINDOW_DAYS, SuggestIntentInput, LinkPreviewInput, ThemesQuery, ExportQuery,
} from '@chronocase/shared';
import { embedderStatus, getEmbedder } from './embedder.mjs';
import { classifyIntent } from './intent.mjs';
import { resolveContact } from './resolver.mjs';
import { themes, digest } from './insights.mjs';
import { streamTicketsCsv } from './export.mjs';
import { VersionedCache } from './cache.mjs';

class EngineError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const fail = (status, code, message) => { throw new EngineError(status, code, message); };

const DAY_MS = 86_400_000;
const STAFF = ['AGENT', 'ESCALATION_MANAGER', 'LEAD'];

function parse(schema, value) {
  const r = schema.safeParse(value ?? {});
  if (!r.success) {
    const issue = r.error.issues[0];
    fail(400, 'BAD_REQUEST', `${issue.path.join('.') || 'body'}: ${issue.message}`);
  }
  return r.data;
}

/** Prior tickets as resolver candidates: one agency, created inside the link window (or on the same reference). */
export async function loadCandidates(prisma, { agencyId, now, bookingRef, exactOnly = false }) {
  const since = new Date(new Date(now).getTime() - LINK_WINDOW_DAYS * DAY_MS);
  const rows = await prisma.ticket.findMany({
    where: { agencyId, ...(exactOnly && bookingRef ? { bookingCase: { bookingRef } }
      : { OR: [{ createdAt: { gte: since } }, ...(bookingRef ? [{ bookingCase: { bookingRef } }] : [])] }) },
    select: { id: true, agencyId: true, bookingCaseId: true, title: true, description: true, intent: true, status: true, createdAt: true,
      bookingCase: { select: { bookingRef: true } } },
    orderBy: { id: 'asc' },
  });
  return rows.map(r => ({ id: r.id, agencyId: r.agencyId, bookingCaseId: r.bookingCaseId, bookingRef: r.bookingCase.bookingRef,
    title: r.title, description: r.description, intentCode: r.intent, status: r.status, createdAt: r.createdAt.toISOString() }));
}

/**
 * For the create path in apps/api: decides which BookingCase a new contact belongs to.
 * EXACT_REF -> use that case; AUTO_SIMILAR -> provisional link into that case (write a LINKED event with
 * { linkType, score, provisional: true }); NEW -> upsert a case on the given reference as today.
 */
export async function resolveForCreate(prisma, { agencyId, bookingRef, title, description, intentCode, now, suggestions = true }) {
  const ref = normalizeBookingRef(bookingRef) ?? normalizeBookingRef(`${title} ${description}`);
  // Conflicting explicit references can only be suggestions. Ticket creation does
  // not consume suggestions, so skip semantic scoring of other bookings there.
  const candidates = ref && !suggestions
    ? await loadCandidates(prisma, { agencyId, now, bookingRef: ref, exactOnly: true })
    : await loadCandidates(prisma, { agencyId, now, bookingRef: ref });
  return resolveContact({ agencyId, bookingRef: ref ?? bookingRef, title, description, intentCode, createdAt: now }, candidates, { now });
}

export async function registerEngines(app, { prisma, clock = () => new Date(), jwtSecret, authenticate } = {}) {
  const themesCache = new VersionedCache({ max: 64, ttlMs: 10 * 60_000 });
  // Same rule as apps/api: no built-in fallback secret. Pass the API's JWT_SECRET, or its own authenticate(req).
  if (!authenticate && (!jwtSecret || jwtSecret.length < 32)) throw new Error('registerEngines needs authenticate(req) or a JWT_SECRET of at least 32 characters');
  const key = authenticate ? null : new TextEncoder().encode(jwtSecret);

  async function currentUser(req) {
    if (authenticate) return authenticate(req);
    const header = req.headers.authorization ?? '';
    if (!header.startsWith('Bearer ')) fail(401, 'UNAUTHORIZED', 'Sign in first');
    let payload;
    try { ({ payload } = await jwtVerify(header.slice(7), key, { algorithms: ['HS256'] })); } catch { fail(401, 'UNAUTHORIZED', 'Session expired or invalid'); }
    const user = await prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user) fail(401, 'UNAUTHORIZED', 'Unknown user');
    return user;
  }
  const need = (user, perm) => { if (!can(user.role, perm)) fail(403, 'FORBIDDEN', 'Not allowed for your role'); };
  const staff = user => { if (!STAFF.includes(user.role)) fail(403, 'FORBIDDEN', 'Not allowed for your role'); };

  // Errors from these routes use the shared shape even if the host app's handler does not know EngineError.
  const wrap = handler => async (req, reply) => {
    try { return await handler(req, reply); } catch (err) {
      if (err instanceof EngineError) return reply.code(err.status).send({ error: { code: err.code, message: err.message } });
      if (err?.status && err?.code) return reply.code(err.status).send({ error: { code: err.code, message: err.message } });
      throw err;
    }
  };

  async function ticketFor(user, raw) {
    if (!/^[1-9]\d{0,9}$/.test(String(raw))) fail(404, 'NOT_FOUND', 'Ticket not found');
    const t = await prisma.ticket.findFirst({
      where: { id: Number(raw), ...(user.organizationId && { agency: { organizationId: user.organizationId } }) },
      include: { agency: true, assignee: true, bookingCase: true,
        envelopes: { include: { participants: true, messages: { select: { createdAt: true } } } } },
    });
    if (!t || (user.role === 'REQUESTER' && t.agencyId !== user.agencyId)) fail(404, 'NOT_FOUND', 'Ticket not found');
    return t;
  }

  app.get('/api/engines/health', wrap(async req => {
    await currentUser(req);
    const selected = getEmbedder();
    const { state } = embedderStatus();
    const e = await selected;
    return { embedder: { name: e.name, model: e.model, fallbackReason: e.fallbackReason ?? null, state }, bands: e.bands, linkWindowDays: LINK_WINDOW_DAYS };
  }));

  app.post('/api/intent/suggest', wrap(async req => {
    const user = await currentUser(req);
    need(user, 'ticket:create');
    const { title, description } = parse(SuggestIntentInput, req.body);
    if (!`${title}${description}`.trim()) fail(400, 'BAD_REQUEST', 'title or description: required');
    const r = await classifyIntent(`${title}. ${description}`);
    return r;
  }));

  // Re-suggest intent once the conversation has moved on: title, description, then the newest
  // requester-visible comments and agency side-conversation messages (staff only, agency-scoped).
  // Supplier threads are left out: they discuss the fix with the hotel, not what the agency asked for.
  // A change is proposed only on keyword-rule evidence; a nearest-example guess alone never
  // overrides the intent a person already set.
  app.get('/api/tickets/:id/intent-suggestion', wrap(async req => {
    const user = await currentUser(req);
    staff(user);
    const t = await ticketFor(user, req.params.id);
    const [comments, messages] = await Promise.all([
      prisma.ticketComment.findMany({ where: { ticketId: t.id, internal: false }, orderBy: { createdAt: 'desc' }, take: 10, select: { body: true } }),
      prisma.envelopeMessage.findMany({ where: { envelope: { ticketId: t.id, kind: 'AGENCY' } }, orderBy: { createdAt: 'desc' }, take: 10, select: { body: true } }),
    ]);
    const conversation = [...comments, ...messages].map(m => m.body).join('. ');
    const text = `${t.title}. ${t.description}. ${conversation}`.slice(0, 5000);
    const r = await classifyIntent(text);
    return { ticketId: t.id, current: t.intent, ...r, changed: r.code !== t.intent && r.method !== 'PROTOTYPE',
      sources: { comments: comments.length, envelopeMessages: messages.length } };
  }));

  app.post('/api/link/preview', wrap(async req => {
    const user = await currentUser(req);
    need(user, 'ticket:create');
    const body = parse(LinkPreviewInput, req.body);
    let agencyId = user.agencyId;
    if (user.role !== 'REQUESTER') {
      if (!body.agencyId) fail(400, 'BAD_REQUEST', 'agencyId: required when staff preview a link');
      agencyId = body.agencyId;
      const own = await prisma.agency.findFirst({ where: { id: agencyId, ...(user.organizationId && { organizationId: user.organizationId }) } });
      if (!own) fail(400, 'BAD_REQUEST', 'agencyId: unknown agency');
    }
    return resolveForCreate(prisma, { agencyId, suggestions: true, bookingRef: body.bookingRef, title: body.title, description: body.description,
      intentCode: body.intent, now: clock() });
  }));

  app.get('/api/tickets/:id/links', wrap(async req => {
    const user = await currentUser(req);
    staff(user);
    const t = await ticketFor(user, req.params.id);
    const candidates = await loadCandidates(prisma, { agencyId: t.agencyId, now: t.createdAt, bookingRef: t.bookingCase.bookingRef });
    const linked = candidates.filter(c => c.bookingCaseId === t.bookingCaseId && c.id !== t.id);
    // Similar tickets on other bookings of the same agency, offered for a manual link.
    const others = candidates.filter(c => c.bookingCaseId !== t.bookingCaseId);
    const r = await resolveContact({ agencyId: t.agencyId, title: t.title, description: t.description, intentCode: t.intent,
      createdAt: t.createdAt.toISOString() }, others, { now: t.createdAt });
    const suggestions = [...(r.linkType === 'AUTO_SIMILAR'
      ? others.filter(o => r.linkedTicketIds.includes(o.id)).map(o => ({ ticketId: o.id, bookingCaseId: o.bookingCaseId, bookingRef: o.bookingRef, title: o.title, score: r.score }))
      : []), ...r.suggestions];
    return {
      ticketId: t.id,
      bookingRef: t.bookingCase.bookingRef,
      linked: linked.map(l => ({ id: l.id, title: l.title, status: l.status, intent: l.intentCode, createdAt: l.createdAt })),
      suggestions,
    };
  }));

  app.get('/api/tickets/:id/digest', wrap(async req => {
    const user = await currentUser(req);
    staff(user);
    const t = await ticketFor(user, req.params.id);
    const linked = await prisma.ticket.findMany({ where: { bookingCaseId: t.bookingCaseId, id: { not: t.id }, createdAt: { lte: t.createdAt } },
      select: { id: true, title: true, intent: true, status: true, createdAt: true } });
    const bullets = digest(
      { id: t.id, bookingRef: t.bookingCase.bookingRef, intentCode: t.intent, status: t.status, financePending: t.financePending,
        dmcPending: t.dmcPending, sla: { state: t.slaState, slackMinutes: t.slackMinutes }, assignee: t.assignee },
      linked.map(l => ({ ...l, intentCode: l.intent })),
      t.envelopes.map(e => ({ kind: e.kind, participants: e.participants, messages: e.messages.map(m => ({ at: m.createdAt })) })),
    );
    return { ticketId: t.id, bullets };
  }));

  app.get('/api/insights/themes', wrap(async req => {
    const user = await currentUser(req);
    need(user, 'report:read');
    const q = parse(ThemesQuery, req.query);
    // Without weekEnding the window ends at the current minute, so repeat views can share one cached result.
    const end = q.weekEnding ? new Date(q.weekEnding) : new Date(Math.floor(clock().getTime() / 60_000) * 60_000);
    const where = { createdAt: { gt: new Date(end.getTime() - 14 * DAY_MS), lte: end },
      ...(user.organizationId && { agency: { organizationId: user.organizationId } }) };
    // The version changes whenever a ticket in the window is added, removed or edited.
    const v = await prisma.ticket.aggregate({ where, _count: { _all: true }, _max: { updatedAt: true } });
    const embedder = await getEmbedder();
    const key = [user.organizationId ?? '-', end.toISOString(), q.limit ?? '-', embedder.name].join('|');
    const version = `${v._count._all}|${v._max.updatedAt?.toISOString() ?? '-'}`;
    return themesCache.get(key, version, async () => {
      const rows = await prisma.ticket.findMany({
        where,
        select: { id: true, title: true, description: true, intent: true, createdAt: true, bookingCase: { select: { bookingRef: true } } },
      });
      return themes(rows.map(r => ({ id: r.id, title: r.title, description: r.description, intentCode: r.intent,
        createdAt: r.createdAt.toISOString(), bookingRef: r.bookingCase.bookingRef })), { now: end, limit: q.limit, embedder });
    });
  }));

  app.get('/api/export/tickets.csv', wrap(async (req, reply) => {
    const user = await currentUser(req);
    need(user, 'export:read');
    const q = parse(ExportQuery, req.query);
    let stream;
    try { stream = await streamTicketsCsv({ ...q, organizationId: user.organizationId }); } catch (err) {
      if (/invalid/.test(err.message)) fail(400, 'BAD_REQUEST', err.message);
      throw err;
    }
    const stamp = clock().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="chronocase-tickets-${stamp}.csv"`);
    reply.header('Cache-Control', 'no-store');
    return reply.send(stream);
  }));
}
