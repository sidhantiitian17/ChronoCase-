import { registerEngines, resolveForCreate } from '@chronocase/engines/plugin';
import { classifyIntent } from '@chronocase/engines';
// ChronoCase API. Routes follow packages/shared/src/api.mjs; bodies follow its zod schemas.
import Fastify from 'fastify';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  LoginInput, CreateTicketInput, TicketQuery, AssignInput, StatusInput, EscalateInput, TransferInput, DependenciesInput, SimClockInput, SimOutageInput, IntentInput,
  CommentInput, OpenEnvelopeInput, EnvelopeMessageInput, can, canTransition, GENERIC_TARGETS, normalizeBookingRef,
} from '@chronocase/shared';
import { HttpError, badRequest, unauthorized, forbidden, notFound, conflict, tooManyRequests, unavailable } from './errors.mjs';
import { signToken, verifyToken, signEventsTicket, EVENTS_TICKET_SECONDS } from './auth.mjs';
import { createEventBus, streamEvents } from './events.mjs';
import { createRateLimiter } from './ratelimit.mjs';
import { routeTicket, listAgents } from './routing.mjs';
import { computeSla, storedSla, AGENCY_WITH_CALENDAR } from './sla.mjs';
import { sweepSla, refreshQscores } from './sweep.mjs';
import { listOutages, addOutage } from './simulation.mjs';
import { orgConfig, calendarsOf, queueExists, regionExists } from './tenant.mjs';
import { seed } from './seed.mjs';
import { TICKET_INCLUDE, DETAIL_INCLUDE, summary, detail, userPublic, routingAddress } from './present.mjs';
import { registerWorkspace } from './workspace.mjs';
import { registerSupplierLinks } from './supplier.mjs';

const STAFF_ROLES = ['AGENT', 'ESCALATION_MANAGER'];

function parse(schema, value) {
  const result = schema.safeParse(value ?? {});
  if (!result.success) {
    const issue = result.error.issues[0];
    throw badRequest(`${issue.path.join('.') || 'body'}: ${issue.message}`);
  }
  return result.data;
}

function require(user, permission) {
  if (!can(user.role, permission)) throw forbidden();
}

const ticketId = raw => {
  if (!/^[1-9]\d{0,9}$/.test(String(raw))) throw notFound('Ticket not found');
  return Number(raw);
};

// Error codes for errors Fastify raises itself (bad JSON, body too large, wrong content type).
const FRAMEWORK_CODES = { 400: 'BAD_REQUEST', 404: 'NOT_FOUND', 413: 'PAYLOAD_TOO_LARGE', 415: 'UNSUPPORTED_MEDIA_TYPE' };
const SAFE_REQUEST_ID = /^[A-Za-z0-9._:-]{1,64}$/;

// Headers for a JSON API that is never framed and never cached by a browser.
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};

// Mutating routes publish a live event for the ticket they changed (after the response is sent).
const LIVE_ROUTES = new Set(['/api/tickets', '/api/envelopes/:envelopeId/messages', '/api/tickets/:id/escalate', '/api/tickets/:id/claim',
  '/api/tickets/:id/assign', '/api/tickets/:id/transfer', '/api/tickets/:id/dependencies', '/api/tickets/:id/status',
  '/api/tickets/:id/intent', '/api/tickets/:id/comments', '/api/tickets/:id/envelopes', '/api/tickets/:id/csat',
  '/api/tickets/:id/macros/:macroId/apply']);
const liveReason = route => route === '/api/tickets' ? 'created' : route.startsWith('/api/envelopes') ? 'envelope-message'
  : route.endsWith('/apply') ? 'macro' : route.split('/').pop();

/**
 * @param {object} opts
 * @param {string} [opts.webOrigin] browser origins allowed by CORS, comma separated (WEB_ORIGIN)
 * @param {boolean|object} [opts.logger] Fastify/pino logger options; false in tests
 * @param {{perIp:number, perEmail:number, windowMs:number}} [opts.loginLimit] sign-in rate limit
 * @param {boolean} [opts.hsts] send Strict-Transport-Security (only behind HTTPS)
 * @param {boolean|string} [opts.trustProxy] honour X-Forwarded-For from a known proxy
 */
export async function buildApp({ prisma, clock, jwtSecret, webOrigin = 'http://localhost:3000', logger = false,
  loginLimit = { perIp: 60, perEmail: 20, windowMs: 60_000 }, hsts = false, trustProxy = false, simulation = false, webhooks = {}, supplierLinks = {}, judgeDemo = false }) {
  if (!jwtSecret || jwtSecret.length < 32) throw new Error('JWT_SECRET is required (at least 32 characters; try: openssl rand -hex 32)');
  if (/^<|generate|change.?me|placeholder/i.test(jwtSecret)) throw new Error('JWT_SECRET still holds the .env.example placeholder; set a real value (openssl rand -hex 32)');
  const app = Fastify({
    logger,
    trustProxy,
    bodyLimit: 256 * 1024,
    // Supplier reply links carry a signed token in the path (about 160 characters); the default limit is 100.
    maxParamLength: 512,
    // Keep a caller's X-Request-Id when it is safe to log, otherwise make one; it is returned on every response.
    genReqId: req => { const given = req.headers['x-request-id']; return typeof given === 'string' && SAFE_REQUEST_ID.test(given) ? given : randomUUID(); },
  });
  const origins = new Set(String(webOrigin).split(',').map(o => o.trim()).filter(Boolean));
  const allowedOrigin = req => (origins.has(req.headers.origin) ? req.headers.origin : null);
  const bus = createEventBus();
  app.decorate('bus', bus);
  let shuttingDown = false;
  const openStreams = new Set();
  app.decorate('markShuttingDown', () => { shuttingDown = true; for (const close of openStreams) close(); });

  app.addHook('onRequest', async (req, reply) => {
    reply.header('X-Request-Id', req.id);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) reply.header(name, value);
    if (hsts) reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    const origin = allowedOrigin(req);
    reply.header('Vary', 'Origin');
    if (origin) {
      reply.header('Access-Control-Allow-Origin', origin);
      reply.header('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Request-Id');
      reply.header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      reply.header('Access-Control-Expose-Headers', 'X-Request-Id, Retry-After');
      reply.header('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') return reply.code(origin ? 204 : 403).send();
  });

  const errorBody = (req, code, message) => ({ error: { code, message, requestId: req.id } });
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send(errorBody(req, err.code, err.message));
    const status = err.statusCode;
    if (err.validation || FRAMEWORK_CODES[status]) return reply.code(status ?? 400).send(errorBody(req, FRAMEWORK_CODES[status] ?? 'BAD_REQUEST', err.message));
    req.log.error({ err }, 'unhandled error');
    return reply.code(500).send(errorBody(req, 'INTERNAL', 'Unexpected server error'));
  });
  app.setNotFoundHandler((req, reply) => reply.code(404).send(errorBody(req, 'NOT_FOUND', 'No such route')));

  // Live events: remember which ticket a successful write touched, publish once the response is out.
  app.addHook('onSend', async (req, reply, payload) => {
    const route = req.routeOptions?.url;
    if (req.method !== 'POST' || reply.statusCode >= 300 || !LIVE_ROUTES.has(route)) return payload;
    let id = req.params?.id ? Number(req.params.id) : null;
    if (!id && typeof payload === 'string') { try { id = JSON.parse(payload).id ?? null; } catch { /* not JSON */ } }
    if (id) req.liveTicket = { id, reason: liveReason(route) };
    return payload;
  });
  app.addHook('onResponse', async req => {
    if (req.liveTicket) await publishTicket(req.liveTicket.id, req.liveTicket.reason).catch(err => req.log.warn({ err }, 'live event failed'));
  });
  async function publishTicket(id, reason) {
    const t = await prisma.ticket.findUnique({ where: { id }, select: { id: true, agencyId: true, version: true, status: true, queue: true,
      slaState: true, agency: { select: { organizationId: true } } } });
    if (!t) return;
    bus.publish({ type: 'ticket.changed', organizationId: t.agency.organizationId, ticketId: t.id, agencyId: t.agencyId,
      version: t.version, status: t.status, queue: t.queue, slaState: t.slaState, reason });
  }

  async function currentUser(req) {
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) throw unauthorized();
    return userFromToken(token);
  }

  async function userFromToken(token, purpose) {
    let payload;
    try { payload = await verifyToken(token, jwtSecret); } catch { throw unauthorized('Session expired or invalid'); }
    if ((payload.purpose ?? null) !== (purpose ?? null)) throw unauthorized('Session expired or invalid'); // an events ticket is not a session
    const user = await prisma.user.findUnique({ where: { id: payload.sub }, include: { agency: { include: AGENCY_WITH_CALENDAR }, organization: true } });
    if (!user) throw unauthorized();
    return user;
  }

  // Loads a ticket the viewer may see; anything outside a requester's agency is reported as not found.
  // Tickets of another organization are reported as not found too (tenant isolation).
  async function visibleTicket(db, user, id, include = DETAIL_INCLUDE) {
    const ticket = await db.ticket.findFirst({ where: { id, agency: { organizationId: user.organizationId } }, include });
    if (!ticket || (user.role === 'REQUESTER' && ticket.agencyId !== user.agencyId)) throw notFound('Ticket not found');
    return ticket;
  }

  const event = (db, ticket, { type, actorId = null, visibility = 'INTERNAL', message, payload = {} }) =>
    db.caseEvent.create({ data: { bookingCaseId: ticket.bookingCaseId, ticketId: ticket.id, type, actorId, visibility, message, payload, createdAt: clock() } });

  // Optimistic write: only succeeds if nobody changed the ticket since we read it.
  async function bump(db, ticket, data) {
    const { count } = await db.ticket.updateMany({ where: { id: ticket.id, version: ticket.version }, data: { ...data, version: ticket.version + 1, updatedAt: clock() } });
    if (count !== 1) throw conflict('The ticket changed since you loaded it; reload and try again');
  }

  const respond = async (db, user, id) => detail(await visibleTicket(db, user, id), user, clock());

  // ---- Health, readiness and live updates --------------------------------------------------------
  app.get('/api/health', async () => ({ ok: true })); // liveness: the process answers
  app.get('/api/ready', async (req, reply) => {
    const database = await prisma.$queryRaw`SELECT 1`.then(() => true, () => false);
    const ok = database && !shuttingDown;
    return reply.code(ok ? 200 : 503).send({ ok, checks: { database, shuttingDown } });
  });

  app.post('/api/events/ticket', async req => {
    const user = await currentUser(req);
    return { ticket: await signEventsTicket(user, jwtSecret), expiresInSeconds: EVENTS_TICKET_SECONDS };
  });
  app.get('/api/events', async (req, reply) => {
    if (shuttingDown) throw unavailable('Server is restarting; reconnect in a moment');
    const ticket = typeof req.query?.ticket === 'string' ? req.query.ticket : null;
    const user = ticket ? await userFromToken(ticket, 'events') : await currentUser(req);
    streamEvents({ bus, user, req, reply, origin: allowedOrigin(req),
      onOpen: close => { openStreams.add(close); req.raw.on('close', () => openStreams.delete(close)); } });
  });
  app.addHook('onClose', async () => { for (const close of openStreams) close(); });

  // ---- SLA sweep and demo Simulation drawer -------------------------------------------------
  const refreshAll = (organizationId, reason) => bus.publish({ type: 'refresh', organizationId, reason });
  const sweep = async () => {
    const result = await sweepSla({ prisma, now: clock() });
    for (const id of new Set([...result.slaChanged, ...result.autoEscalated])) {
      await publishTicket(id, result.autoEscalated.includes(id) ? 'auto-escalated' : 'sla-changed');
    }
    return result;
  };
  app.decorate('sweep', sweep);
  const requireStaff = user => { if (user.role === 'REQUESTER') throw forbidden(); };
  // Simulation writes are a demo tool: off unless the deployment turns them on (CHRONOCASE_SIM=1), and only
  // while the clock is frozen. Reset reseeds the whole database, so it is the Lead's alone.
  const requireFrozen = () => {
    if (!simulation || judgeDemo) throw forbidden('Simulation is off in this deployment (set CHRONOCASE_SIM=1 for a demo)');
    if (!clock.frozen) throw conflict('Simulation needs a frozen clock (set CLOCK_NOW)');
  };
  const simState = async (user, extra) => ({ now: clock().toISOString(), frozen: Boolean(clock.frozen), outages: listOutages(user.organizationId),
    calendars: await calendarsOf(prisma, user.organizationId),
    controls: { enabled: Boolean(simulation && !judgeDemo && clock.frozen), reset: !judgeDemo && can(user.role, 'sim:reset') }, ...extra });

  app.post('/api/ops/sla-sweep', async req => { requireStaff(await currentUser(req)); if (judgeDemo) throw forbidden('Manual sweeps are off in the judging demo'); return sweep(); });
  app.get('/api/sim', async req => { const user = await currentUser(req); requireStaff(user); return simState(user); });
  app.post('/api/sim/clock', async req => {
    const user = await currentUser(req);
    requireStaff(user);
    requireFrozen();
    const { now, advanceMinutes } = parse(SimClockInput, req.body);
    clock.set(now ?? new Date(clock().getTime() + advanceMinutes * 60_000).toISOString());
    const state = await simState(user, { sweep: await sweep() });
    refreshAll(null, 'clock');
    return state;
  });
  app.post('/api/sim/outages', async req => {
    const user = await currentUser(req);
    requireStaff(user);
    requireFrozen();
    const outage = parse(SimOutageInput, req.body);
    if (!(await regionExists(prisma, user.organizationId, outage.region))) throw badRequest('region: unknown region');
    addOutage({ ...outage, organizationId: user.organizationId });
    const state = await simState(user, { sweep: await sweep() });
    refreshAll(null, 'outage');
    return state;
  });
  app.post('/api/sim/reset', async req => {
    const user = await currentUser(req);
    require(user, 'sim:reset');
    requireFrozen();
    clock.reset();
    await seed(prisma); // also clears outages and runs the first sweep
    refreshAll(null, 'reset');
    return simState(user);
  });

  // Sign-in is rate limited per client address and per account, so guessing demo emails is slow.
  const loginByIp = createRateLimiter({ limit: loginLimit.perIp, windowMs: loginLimit.windowMs });
  const loginByEmail = createRateLimiter({ limit: loginLimit.perEmail, windowMs: loginLimit.windowMs });
  app.post('/api/auth/login', async (req, reply) => {
    const { email } = parse(LoginInput, req.body);
    for (const check of [loginByIp.hit(req.ip), loginByEmail.hit(email.toLowerCase())]) {
      if (!check.ok) { reply.header('Retry-After', String(check.retryAfterSeconds)); throw tooManyRequests(); }
    }
    const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() }, include: { agency: { include: AGENCY_WITH_CALENDAR }, organization: true } });
    if (!user) throw unauthorized('Unknown demo account');
    return { token: await signToken(user, jwtSecret), user: userPublic(user) };
  });

  app.get('/api/me', async req => userPublic(await currentUser(req)));
  // The tenant's branding, regions (with working calendars) and queues: the UI builds its filters from this.
  app.get('/api/org/config', async req => orgConfig(prisma, (await currentUser(req)).organizationId));

  app.get('/api/agents', async req => {
    const user = await currentUser(req);
    if (user.role === 'REQUESTER') throw forbidden();
    return listAgents({ prisma, now: clock(), organizationId: user.organizationId });
  });

  app.get('/api/tickets', async req => {
    const user = await currentUser(req);
    const q = parse(TicketQuery, req.query);
    const where = { agency: { organizationId: user.organizationId } };
    if (user.role === 'REQUESTER') where.agencyId = user.agencyId;
    else if (q.view === 'triage') { where.assigneeId = null; where.status = { notIn: ['ESCALATED', 'RESOLVED', 'CLOSED'] }; }
    else if (q.view === 'mine') where.assigneeId = user.id;
    else if (q.view === 'queue') where.status = { notIn: ['RESOLVED', 'CLOSED'] };
    else if (q.view === 'escalations') where.status = 'ESCALATED';
    if (user.role !== 'REQUESTER') {
      // Filters take the tenant's own codes; an unknown one is a mistake worth reporting, not an empty list.
      if (q.queue && !(await queueExists(prisma, user.organizationId, q.queue))) throw badRequest('queue: unknown queue');
      if (q.region && !(await regionExists(prisma, user.organizationId, q.region))) throw badRequest('region: unknown region');
    }
    if (q.queue && user.role !== 'REQUESTER') where.queue = q.queue;
    // A status filter narrows the view; it never widens it (escalations + status=OPEN is empty, not every OPEN ticket).
    if (q.status) where.AND = [...(where.AND ?? []), { status: q.status }];
    // Deck view "Intent": a level-1 code (REFUND) matches all its level-2 codes; a full code matches exactly.
    if (q.region && user.role !== 'REQUESTER') where.agency.region = q.region;
    if (q.intent && user.role !== 'REQUESTER') where.intent = q.intent.includes('::') ? q.intent : { startsWith: q.intent + '::' };
    if (q.bookingRef) where.bookingCase = { bookingRef: normalizeBookingRef(q.bookingRef) ?? q.bookingRef.trim().toUpperCase() };
    // Paged in SQL by the stored Q-score (kept fresh by the SLA sweep), so a 55K-row table stays fast.
    const [total, rows] = await Promise.all([
      prisma.ticket.count({ where }),
      prisma.ticket.findMany({ where, include: TICKET_INCLUDE, orderBy: [{ qscore: 'desc' }, { id: 'asc' }], skip: q.offset, take: q.limit }),
    ]);
    const now = clock();
    const items = rows.map(t => summary(t, now));
    const next = q.offset + items.length;
    return { items, total, nextOffset: next < total ? next : null };
  });

  app.get('/api/tickets/:id', async req => {
    const user = await currentUser(req);
    return respond(prisma, user, ticketId(req.params.id));
  });

  app.post('/api/tickets', async (req, reply) => {
    const user = await currentUser(req);
    require(user, 'ticket:create');
    const body = parse(CreateTicketInput, req.body);
    let agency;
    if (user.role === 'REQUESTER') agency = user.agency;
    else {
      if (!body.agencyId) throw badRequest('agencyId: required when staff create a ticket');
      agency = await prisma.agency.findFirst({ where: { id: body.agencyId, organizationId: user.organizationId }, include: AGENCY_WITH_CALENDAR });
      if (!agency) throw badRequest('agencyId: unknown agency');
    }
    const bookingRef = normalizeBookingRef(body.bookingRef) ?? normalizeBookingRef(`${body.title} ${body.description}`) ??
      body.bookingRef.trim().toUpperCase();
    // Two-level intent: the requester's pick wins; otherwise rules first, then FastEmbed prototypes (engines).
    const intent = body.intent
      ? { code: body.intent, source: 'SELECTED', confidence: null }
      : await classifyIntent(`${body.title}. ${body.description}`).then(r => ({ code: r.code, source: 'SUGGESTED', confidence: r.confidence }));
    // Finance is a workflow step, not a login role: a refund starts with Finance sign-off pending.
    // Requesters never set internal dependency flags; staff may set them explicitly.
    const staff = user.role !== 'REQUESTER';
    const financePending = (staff && body.financePending) || intent.code.startsWith('REFUND::');
    const dmcPending = staff ? body.dmcPending : false;
    const now = clock();
    const route = await routeTicket({ prisma, now, agency, priority: body.priority });
    // Entity resolver (engines): exact reference first, then same-agency similarity inside the link window.
    // An AUTO_SIMILAR match joins that booking case provisionally; identical references across agencies never link.
    const resolved = await resolveForCreate(prisma, { agencyId: agency.id, bookingRef, title: body.title, description: body.description,
      intentCode: intent.code, now, suggestions: false });
    const similarCase = resolved.linkType === 'AUTO_SIMILAR' && resolved.bookingCaseId
      ? await prisma.bookingCase.findFirst({ where: { id: resolved.bookingCaseId, agencyId: agency.id } }) : null;

    // The first contacts on a new booking can race to create its case: the loser's insert hits the unique key,
    // so it runs again and joins the case the winner made.
    const id = await retryOnUniqueRace(() => prisma.$transaction(async tx => {
      const dates = { ...(body.checkIn && { checkIn: new Date(body.checkIn) }), ...(body.lcd && { lcd: new Date(body.lcd) }) };
      const bookingCase = await tx.bookingCase.upsert({
        where: { agencyId_bookingRef: { agencyId: agency.id, bookingRef: similarCase?.bookingRef ?? bookingRef } },
        // The increment always writes the row, so concurrent contacts on one booking queue on its row lock and
        // each counts the tickets committed before it (no lost repeat); the exact count is stored below.
        create: { agencyId: agency.id, bookingRef, ...dates, repeatCount: 1, createdAt: now },
        update: { ...dates, repeatCount: { increment: 1 } },
        include: { tickets: { select: { id: true }, orderBy: { id: 'asc' } } },
      });
      const priors = bookingCase.tickets.map(t => t.id);
      const repeatCount = priors.length + 1;
      const draft = { priority: body.priority, financePending, dmcPending };
      const sla = storedSla(computeSla({ now, bookingCase, ticket: draft, agency, repeatCount }));
      const ticket = await tx.ticket.create({
        data: {
          bookingCaseId: bookingCase.id, agencyId: agency.id, requesterId: user.role === 'REQUESTER' ? user.id : null,
          title: body.title, description: body.description, priority: body.priority,
          status: route.assigneeId ? 'OPEN' : 'NEW', queue: route.queue, assigneeId: route.assigneeId,
          intent: intent.code, intentSource: intent.source, intentConfidence: intent.confidence,
          financePending, dmcPending, ...sla,
          routingRuleId: route.ruleId, routingAuditReason: route.reason, createdAt: now, updatedAt: now,
        },
      });
      await tx.bookingCase.update({ where: { id: bookingCase.id }, data: { repeatCount } });
      if (priors.length) await refreshQscores(tx, { id: { in: priors } }, now);
      await event(tx, ticket, { type: 'CREATED', actorId: user.id, visibility: 'PUBLIC', message: `Ticket created by ${user.name}` });
      if (priors.length) {
        const auto = Boolean(similarCase);
        await event(tx, ticket, { type: 'LINKED', visibility: 'PUBLIC',
          payload: { priors, linkType: auto ? 'AUTO_SIMILAR' : 'EXACT_REF', score: auto ? resolved.score : 1, provisional: auto },
          message: auto
            ? `Provisionally linked to similar contacts ${priors.map(p => `#${p}`).join(', ')} on ${bookingCase.bookingRef} (similarity ${resolved.score})`
            : `Linked to earlier contacts ${priors.map(p => `#${p}`).join(', ')} on ${bookingRef}` });
      }
      await event(tx, ticket, { type: 'ROUTED', message: route.reason, payload: { ruleId: route.ruleId, queue: route.queue } });
      if (route.assigneeId) {
        const agent = await tx.user.findUnique({ where: { id: route.assigneeId } });
        await event(tx, ticket, { type: 'ASSIGNED', message: `Assigned to ${agent.name}`, payload: { assigneeId: agent.id } });
        await event(tx, ticket, { type: 'STATUS_CHANGED', visibility: 'PUBLIC', message: 'Status NEW -> OPEN' });
      }
      return ticket.id;
    }));
    return reply.code(201).send(await respond(prisma, user, id));
  });

  app.post('/api/tickets/:id/escalate', async req => {
    const user = await currentUser(req);
    const id = ticketId(req.params.id);
    const ticket = await visibleTicket(prisma, user, id, TICKET_INCLUDE);
    require(user, 'ticket:escalate');
    const { reason } = parse(EscalateInput, req.body);
    if (ticket.status === 'ESCALATED') return respond(prisma, user, id); // idempotent: no second event
    if (!canTransition(ticket.status, 'ESCALATED')) throw conflict(`A ${ticket.status} ticket cannot be escalated`);
    await prisma.$transaction(async tx => {
      await bump(tx, ticket, { status: 'ESCALATED', queue: 'ESCALATIONS', assigneeId: null, escalatedAt: clock() });
      await event(tx, ticket, { type: 'ESCALATED', actorId: user.id, visibility: 'PUBLIC',
        message: 'Escalated to the Escalation Manager queue', payload: { reason: reason ?? null, from: ticket.status } });
    });
    return respond(prisma, user, id);
  });

  app.post('/api/tickets/:id/claim', async req => {
    const user = await currentUser(req);
    const id = ticketId(req.params.id);
    const ticket = await visibleTicket(prisma, user, id, TICKET_INCLUDE);
    require(user, 'ticket:claim');
    if (ticket.status !== 'ESCALATED') throw conflict('Only escalated tickets can be claimed');
    if (ticket.assigneeId === user.id) return respond(prisma, user, id);
    if (ticket.assigneeId) throw conflict(`Already claimed by ${ticket.assignee.name}`);
    await prisma.$transaction(async tx => {
      await bump(tx, ticket, { assigneeId: user.id });
      await event(tx, ticket, { type: 'CLAIMED', actorId: user.id, visibility: 'PUBLIC', message: `Claimed by ${user.name}` });
    });
    return respond(prisma, user, id);
  });

  app.post('/api/tickets/:id/assign', async req => {
    const user = await currentUser(req);
    const id = ticketId(req.params.id);
    const ticket = await visibleTicket(prisma, user, id, TICKET_INCLUDE);
    require(user, 'ticket:assign');
    const { assigneeId, expectedVersion } = parse(AssignInput, req.body);
    if (expectedVersion != null && expectedVersion !== ticket.version) throw conflict('The ticket changed since you loaded it');
    let target = null;
    if (assigneeId) {
      target = await prisma.user.findFirst({ where: { id: assigneeId, organizationId: user.organizationId } });
      if (!target || !STAFF_ROLES.includes(target.role)) throw badRequest('assigneeId: must be an agent or escalation manager');
    }
    if ((ticket.assigneeId ?? null) === (target?.id ?? null)) return respond(prisma, user, id);
    // Side-conversation participants are deliberately untouched: recipients survive reassignment.
    await prisma.$transaction(async tx => {
      await bump(tx, ticket, { assigneeId: target?.id ?? null });
      const from = ticket.assignee?.name;
      await event(tx, ticket, target
        ? { type: 'ASSIGNED', actorId: user.id, message: from ? `Reassigned from ${from} to ${target.name}` : `Assigned to ${target.name}`, payload: { assigneeId: target.id } }
        : { type: 'UNASSIGNED', actorId: user.id, message: `Unassigned from ${from}` });
    });
    return respond(prisma, user, id);
  });

  app.post('/api/tickets/:id/transfer', async req => {
    const user = await currentUser(req);
    const id = ticketId(req.params.id);
    const ticket = await visibleTicket(prisma, user, id, TICKET_INCLUDE);
    require(user, 'ticket:assign');
    const { queue, assigneeId, reason, expectedVersion } = parse(TransferInput, req.body);
    if (!(await queueExists(prisma, user.organizationId, queue))) throw badRequest('queue: unknown queue');
    if (expectedVersion != null && expectedVersion !== ticket.version) throw conflict('The ticket changed since you loaded it');
    if (['RESOLVED', 'CLOSED'].includes(ticket.status)) throw conflict(`Cannot transfer a ${ticket.status} ticket`);
    if (queue === ticket.queue && (assigneeId ?? null) === (ticket.assigneeId ?? null)) throw conflict('The ticket is already there');
    let target = null;
    if (assigneeId) {
      target = await prisma.user.findFirst({ where: { id: assigneeId, organizationId: user.organizationId } });
      if (!target || !STAFF_ROLES.includes(target.role)) throw badRequest('assigneeId: must be an agent or escalation manager');
    }
    // Finance hold (deck P2 "Finance hold"): moving into FINANCE parks the ticket as PENDING with the 2h Finance
    // reserve on; moving out returns it to OPEN with the reserve cleared. Other moves leave status and flags alone.
    const intoFinance = queue === 'FINANCE' && ticket.queue !== 'FINANCE';
    const outOfFinance = ticket.queue === 'FINANCE' && queue !== 'FINANCE';
    const changes = { queue, assigneeId: target?.id ?? null };
    if (intoFinance) {
      changes.financePending = true;
      if (['NEW', 'OPEN'].includes(ticket.status)) changes.status = 'PENDING';
    } else if (outOfFinance) {
      changes.financePending = false;
      if (ticket.status === 'PENDING') changes.status = 'OPEN';
    }
    if ('financePending' in changes && changes.financePending !== ticket.financePending) {
      Object.assign(changes, storedSla(computeSla({ now: clock(), bookingCase: ticket.bookingCase,
        ticket: { priority: ticket.priority, financePending: changes.financePending, dmcPending: ticket.dmcPending },
        agency: ticket.agency, repeatCount: ticket.bookingCase.repeatCount })));
    }
    // Envelope participants are deliberately untouched: recipients survive transfer (deck invariant 1).
    await prisma.$transaction(async tx => {
      await bump(tx, ticket, changes);
      const who = [ticket.assignee?.name, target?.name];
      const parts = [`Transferred from ${ticket.queue} to ${queue}`];
      if (who[0] !== who[1]) parts.push(who[1] ? `${who[0] ? `${who[0]} -> ` : ''}${who[1]}` : `unassigned from ${who[0]}`);
      await event(tx, ticket, { type: 'TRANSFERRED', actorId: user.id, message: parts.join(', ') + (reason ? `: ${reason}` : ''),
        payload: { fromQueue: ticket.queue, toQueue: queue, fromAssigneeId: ticket.assigneeId, toAssigneeId: target?.id ?? null } });
      if (changes.status && changes.status !== ticket.status) {
        await event(tx, ticket, { type: 'STATUS_CHANGED', actorId: user.id, visibility: 'PUBLIC', message: `Status ${ticket.status} -> ${changes.status}` });
      }
      if ('financePending' in changes && changes.financePending !== ticket.financePending) {
        await event(tx, ticket, { type: 'DEPENDENCY_CHANGED', actorId: user.id,
          message: `Finance ${changes.financePending ? 'pending' : 'cleared'}; slack now ${changes.slackMinutes} min (${changes.slaState})`,
          payload: { financePending: changes.financePending, dmcPending: ticket.dmcPending, slackMinutes: changes.slackMinutes } });
        if (changes.slaState !== ticket.slaState) {
          await event(tx, ticket, { type: 'SLA_CHANGED', message: `SLA ${ticket.slaState} -> ${changes.slaState}`, payload: { from: ticket.slaState, to: changes.slaState } });
        }
      }
    });
    return respond(prisma, user, id);
  });

  app.post('/api/tickets/:id/dependencies', async req => {
    const user = await currentUser(req);
    const id = ticketId(req.params.id);
    const ticket = await visibleTicket(prisma, user, id, TICKET_INCLUDE);
    require(user, 'ticket:status');
    const input = parse(DependenciesInput, req.body);
    if (input.expectedVersion != null && input.expectedVersion !== ticket.version) throw conflict('The ticket changed since you loaded it');
    const financePending = input.financePending ?? ticket.financePending;
    const dmcPending = input.dmcPending ?? ticket.dmcPending;
    if (financePending === ticket.financePending && dmcPending === ticket.dmcPending) return respond(prisma, user, id);
    const sla = storedSla(computeSla({ now: clock(), bookingCase: ticket.bookingCase, ticket: { priority: ticket.priority, financePending, dmcPending },
      agency: ticket.agency, repeatCount: ticket.bookingCase.repeatCount }));
    await prisma.$transaction(async tx => {
      await bump(tx, ticket, { financePending, dmcPending, ...sla });
      const flag = (name, v) => `${name} ${v ? 'pending' : 'cleared'}`;
      const changes = [];
      if (financePending !== ticket.financePending) changes.push(flag('Finance', financePending));
      if (dmcPending !== ticket.dmcPending) changes.push(flag('DMC', dmcPending));
      await event(tx, ticket, { type: 'DEPENDENCY_CHANGED', actorId: user.id, message: `${changes.join(', ')}; slack now ${sla.slackMinutes} min (${sla.slaState})`,
        payload: { financePending, dmcPending, slackMinutes: sla.slackMinutes } });
      if (sla.slaState !== ticket.slaState) {
        await event(tx, ticket, { type: 'SLA_CHANGED', message: `SLA ${ticket.slaState} -> ${sla.slaState}`, payload: { from: ticket.slaState, to: sla.slaState } });
      }
    });
    return respond(prisma, user, id);
  });

  app.post('/api/tickets/:id/status', async req => {
    const user = await currentUser(req);
    const id = ticketId(req.params.id);
    const ticket = await visibleTicket(prisma, user, id, TICKET_INCLUDE);
    require(user, 'ticket:status');
    const { to, expectedVersion } = parse(StatusInput, req.body);
    if (expectedVersion != null && expectedVersion !== ticket.version) throw conflict('The ticket changed since you loaded it');
    if (!GENERIC_TARGETS.includes(to)) throw conflict(`Use the dedicated action to move a ticket to ${to}`);
    if (!canTransition(ticket.status, to)) throw conflict(`Cannot move a ${ticket.status} ticket to ${to}`);
    await prisma.$transaction(async tx => {
      await bump(tx, ticket, { status: to });
      await event(tx, ticket, { type: 'STATUS_CHANGED', actorId: user.id, visibility: 'PUBLIC', message: `Status ${ticket.status} -> ${to}` });
    });
    return respond(prisma, user, id);
  });

  app.post('/api/tickets/:id/intent', async req => {
    const user = await currentUser(req);
    const id = ticketId(req.params.id);
    const ticket = await visibleTicket(prisma, user, id, TICKET_INCLUDE);
    require(user, 'ticket:intent');
    const { intent } = parse(IntentInput, req.body);
    await prisma.$transaction(async tx => {
      await bump(tx, ticket, { intent, intentSource: 'OVERRIDE', intentConfidence: null });
      await event(tx, ticket, { type: 'INTENT_CHANGED', actorId: user.id, message: `Intent changed from ${ticket.intent} to ${intent}` });
    });
    return respond(prisma, user, id);
  });

  app.post('/api/tickets/:id/comments', async req => {
    const user = await currentUser(req);
    const id = ticketId(req.params.id);
    const ticket = await visibleTicket(prisma, user, id, TICKET_INCLUDE);
    require(user, 'comment:public');
    const { body, internal } = parse(CommentInput, req.body);
    if (internal) require(user, 'comment:internal');
    await prisma.$transaction(async tx => {
      await tx.ticketComment.create({ data: { ticketId: id, authorId: user.id, body, internal, createdAt: clock() } });
      await event(tx, ticket, { type: 'COMMENT_ADDED', actorId: user.id, visibility: internal ? 'INTERNAL' : 'PUBLIC',
        message: internal ? `Internal note by ${user.name}` : `Reply by ${user.name}` });
    });
    return respond(prisma, user, id);
  });

  app.post('/api/tickets/:id/envelopes', async req => {
    const user = await currentUser(req);
    const id = ticketId(req.params.id);
    const ticket = await visibleTicket(prisma, user, id, TICKET_INCLUDE);
    require(user, 'envelope:write');
    const body = parse(OpenEnvelopeInput, req.body);
    const seen = new Set();
    const participants = [...body.to.map(email => ({ email, role: 'TO' })), ...body.cc.map(email => ({ email, role: 'CC' }))]
      .map(p => ({ ...p, email: p.email.toLowerCase() }))
      .filter(p => !seen.has(p.email) && seen.add(p.email));
    const token = randomBytes(8).toString('hex').slice(0, 10);
    await prisma.$transaction(async tx => {
      await tx.envelopeChannel.create({
        data: {
          ticketId: id, kind: body.kind, subject: body.subject, routingToken: token, createdById: user.id, createdAt: clock(),
          participants: { create: participants.map(p => ({ ...p, isPinned: true })) },
          messages: { create: [{ fromEmail: routingAddress(token), body: body.body, deliveredToList: participants.map(p => p.email), createdAt: clock() }] },
        },
      });
      await event(tx, ticket, { type: 'ENVELOPE_OPENED', actorId: user.id,
        message: `${body.kind === 'SUPPLIER' ? 'Supplier' : 'Agency'} side conversation opened with ${body.to.join(', ')}` });
    });
    return respond(prisma, user, id);
  });

  app.post('/api/envelopes/:envelopeId/messages', async req => {
    const user = await currentUser(req);
    require(user, 'envelope:write');
    const { body } = parse(EnvelopeMessageInput, req.body);
    const envelopeId = String(req.params.envelopeId);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(envelopeId)) throw notFound('Side conversation not found');
    const envelope = await prisma.envelopeChannel.findFirst({ where: { id: envelopeId, ticket: { agency: { organizationId: user.organizationId } } }, include: { participants: true } });
    if (!envelope) throw notFound('Side conversation not found');
    const ticket = await visibleTicket(prisma, user, envelope.ticketId, TICKET_INCLUDE);
    const recipients = envelope.participants.filter(p => p.isPinned).map(p => p.email).sort();
    await prisma.$transaction(async tx => {
      await tx.envelopeMessage.create({ data: { envelopeId: envelope.id, fromEmail: routingAddress(envelope.routingToken), body, deliveredToList: recipients, createdAt: clock() } });
      await event(tx, ticket, { type: 'ENVELOPE_MESSAGE', actorId: user.id, message: `Message sent to ${recipients.join(', ')}` });
    });
    return respond(prisma, user, envelope.ticketId);
  });

  // Engine routes: intent suggest, link preview, ticket links, digest, insights themes, streamed CSV export.
  // They reuse this API's session check, so roles, agency scope and error shapes stay identical.
  await registerEngines(app, { prisma, clock, authenticate: req => currentUser(req) });
  // Macros, CSAT and webhooks.
  await registerWorkspace(app, { prisma, clock, bus, currentUser, visibleTicket, event, respond, parse, require, ticketId, webhooks, judgeDemo });
  // Supplier reply links: one signed, expiring link per supplier recipient (no session; replies need repliesEnabled).
  registerSupplierLinks(app, { prisma, clock, jwtSecret, currentUser, visibleTicket, event, require, parse, publish: publishTicket,
    repliesEnabled: !judgeDemo && supplierLinks.repliesEnabled === true, ttlHours: supplierLinks.ttlHours ?? 168 });
  return app;
}

/** Runs fn again (up to three tries) when a concurrent insert won a unique key it also wanted. */
async function retryOnUniqueRace(fn, tries = 3) {
  for (let attempt = 1; ; attempt++) {
    try { return await fn(); } catch (err) {
      if (err?.code !== 'P2002' || attempt >= tries) throw err;
    }
  }
}
