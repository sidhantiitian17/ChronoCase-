// Agent workspace extras: macros (canned replies with intent-aware suggestions), CSAT after a ticket is
// resolved, and outbound webhooks. Same session check, roles, tenant scope and error bodies as app.mjs.
import { createHmac, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import {
  can, MacroInput, MacroUpdate, ApplyMacroInput, CsatInput, CsatQuery, WebhookInput, WebhookUpdate,
} from '@chronocase/shared';
import { badRequest, conflict, forbidden, notFound } from './errors.mjs';
import { TICKET_INCLUDE } from './present.mjs';

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_WEBHOOKS = 10;
const RESOLVED = ['RESOLVED', 'CLOSED'];
const iso = d => (d ? new Date(d).toISOString() : null);
const family = intent => String(intent).split('::')[0];

// ---- Macros ---------------------------------------------------------------------------------------

const macroOut = m => ({ id: m.id, title: m.title, body: m.body, intents: m.intents, internal: m.internal, usageCount: m.usageCount, updatedAt: iso(m.updatedAt) });

/** How well a macro fits a ticket's intent, or null when it is for other intents. */
export function macroMatch(macro, intent) {
  if (!macro.intents.length) return 'GENERAL';
  if (macro.intents.includes(intent)) return 'EXACT';
  if (macro.intents.some(i => family(i) === family(intent))) return 'FAMILY';
  return null;
}
const MATCH_RANK = { EXACT: 0, FAMILY: 1, GENERAL: 2 };

/** Fills {{placeholders}} from the ticket and the agent; unknown placeholders stay as written. */
export function renderMacro(body, { ticket, agent }) {
  const checkIn = ticket.bookingCase.checkIn ? new Date(ticket.bookingCase.checkIn).toISOString().slice(0, 10) : 'the check-in date';
  const values = {
    'requester.name': ticket.requester?.name ?? ticket.agency.name,
    'agency.name': ticket.agency.name,
    bookingRef: ticket.bookingCase.bookingRef,
    'agent.name': agent.name,
    'ticket.id': String(ticket.id),
    checkIn,
  };
  return body.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (all, key) => (key in values ? values[key] : all));
}

// ---- Webhooks -------------------------------------------------------------------------------------

/** True for loopback, private, link-local, carrier-grade NAT and other non-public addresses. */
export function isPrivateAddress(address) {
  const v = isIP(address);
  if (v === 4) {
    const [a, b] = address.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  if (v === 6) {
    const s = address.toLowerCase();
    const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return s === '::' || s === '::1' || /^f[cd]/.test(s) || /^fe[89ab]/.test(s) || s.startsWith('ff');
  }
  return true;
}

/** A webhook URL must be https on a public host (http and private hosts only with allowPrivate, for local testing). */
export function checkWebhookUrl(raw, { allowPrivate = false } = {}) {
  let url;
  try { url = new URL(raw); } catch { throw badRequest('url: not a valid URL'); }
  if (url.username || url.password) throw badRequest('url: must not contain a user name or password');
  if (url.protocol !== 'https:' && !(allowPrivate && url.protocol === 'http:')) throw badRequest('url: must start with https://');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!allowPrivate && (host === 'localhost' || host.endsWith('.localhost') || (isIP(host) && isPrivateAddress(host)))) {
    throw badRequest('url: must point at a public host');
  }
  return url.toString();
}

export function signature(secret, timestamp, body) {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

const deliveryOut = d => ({ id: d.id, event: d.event, status: d.status, attempts: d.attempts, responseStatus: d.responseStatus ?? null,
  error: d.error ?? null, ticketId: d.ticketId ?? null, createdAt: iso(d.createdAt), deliveredAt: iso(d.deliveredAt) });
const webhookOut = w => ({ id: w.id, url: w.url, events: w.events, active: w.active, createdAt: iso(w.createdAt),
  lastDelivery: w.deliveries?.[0] ? deliveryOut(w.deliveries[0]) : null });

/**
 * Sends signed webhook deliveries for live ticket events. Deliveries run in the background with three
 * attempts; every attempt is recorded so a Lead can see what the receiver answered.
 */
export function createWebhookDispatcher({ prisma, bus, log, allowPrivate = false, retryMs = 2000, timeoutMs = 5000 }) {
  const pending = new Set();
  const track = promise => { pending.add(promise); promise.finally(() => pending.delete(promise)); return promise; };

  async function attempt(hook, delivery, body) {
    const url = new URL(hook.url);
    if (!allowPrivate) {
      // Resolve now, not only when the URL was saved, so a DNS change cannot point a webhook inside the network.
      const host = url.hostname.replace(/^\[|\]$/g, '');
      const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
      if (!addresses.length || addresses.some(a => isPrivateAddress(a.address))) throw new Error('host resolves to a private address');
    }
    const timestamp = String(Math.floor(Date.now() / 1000));
    const res = await fetch(url, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs),
      headers: { 'content-type': 'application/json', 'user-agent': 'ChronoCase-Webhooks/1', 'x-chronocase-event': delivery.event,
        'x-chronocase-delivery': delivery.id, 'x-chronocase-timestamp': timestamp, 'x-chronocase-signature': signature(hook.secret, timestamp, body) },
      body,
    });
    await res.body?.cancel().catch(() => {});
    return res.status;
  }

  async function deliver(hook, delivery, payload, { tries = 3 } = {}) {
    const body = JSON.stringify({ id: delivery.id, ...payload });
    let last = { status: 'FAILED', responseStatus: null, error: null };
    for (let n = 1; n <= tries; n++) {
      try {
        const code = await attempt(hook, delivery, body);
        last = code >= 200 && code < 300 ? { status: 'SUCCEEDED', responseStatus: code, error: null }
          : { status: 'FAILED', responseStatus: code, error: `receiver answered ${code}` };
      } catch (err) {
        last = { status: 'FAILED', responseStatus: null, error: String(err?.name === 'TimeoutError' ? 'timed out' : err?.message ?? err).slice(0, 300) };
      }
      const done = last.status === 'SUCCEEDED' || n === tries;
      delivery = await prisma.webhookDelivery.update({ where: { id: delivery.id },
        data: { attempts: n, ...(done ? { status: last.status } : {}), responseStatus: last.responseStatus, error: last.error,
          ...(last.status === 'SUCCEEDED' && { deliveredAt: new Date() }) } });
      if (done) break;
      await new Promise(r => setTimeout(r, retryMs * 5 ** (n - 1)));
    }
    return delivery;
  }

  async function onTicketChanged(ev) {
    const name = ev.reason === 'created' ? 'ticket.created' : 'ticket.updated';
    const hooks = await prisma.webhook.findMany({ where: { organizationId: ev.organizationId, active: true, events: { has: name } } });
    if (!hooks.length) return;
    const t = await prisma.ticket.findUnique({ where: { id: ev.ticketId }, include: { agency: { include: { organization: true } }, bookingCase: true } });
    if (!t) return;
    const payload = { event: name, occurredAt: ev.at, organization: t.agency.organization.slug,
      ticket: { id: t.id, status: t.status, queue: t.queue, priority: t.priority, slaState: t.slaState, intent: t.intent,
        agency: t.agency.code, bookingRef: t.bookingCase.bookingRef, version: t.version, reason: ev.reason } };
    await Promise.all(hooks.map(async hook => {
      const delivery = await prisma.webhookDelivery.create({ data: { webhookId: hook.id, event: name, ticketId: t.id } });
      await deliver(hook, delivery, payload);
    }));
  }

  const unsubscribe = bus.subscribe(ev => {
    if (ev.type !== 'ticket.changed' || !ev.organizationId) return;
    track(onTicketChanged(ev).catch(err => log?.warn({ err }, 'webhook dispatch failed')));
  });

  return {
    /** Sends one ping (one attempt) and returns the recorded delivery. */
    async ping(hook, organizationSlug) {
      const delivery = await prisma.webhookDelivery.create({ data: { webhookId: hook.id, event: 'ping' } });
      return track(deliver(hook, delivery, { event: 'ping', occurredAt: new Date().toISOString(), organization: organizationSlug, ticket: null }, { tries: 1 }));
    },
    /** Resolves once every delivery started so far has finished (tests, shutdown). */
    settled: () => Promise.allSettled([...pending]),
    close: async () => { unsubscribe(); await Promise.race([Promise.allSettled([...pending]), new Promise(r => setTimeout(r, 3000))]); },
  };
}

// ---- Routes ---------------------------------------------------------------------------------------

export async function registerWorkspace(app, { prisma, clock, bus, currentUser, visibleTicket, event, respond, parse, require, ticketId,
  webhooks: webhookOptions = {}, judgeDemo = false }) {
  const dispatcher = judgeDemo ? null : createWebhookDispatcher({ prisma, bus, log: app.log, ...webhookOptions });
  app.decorate('webhooksSettled', dispatcher?.settled ?? (() => Promise.resolve()));
  if (dispatcher) app.addHook('onClose', dispatcher.close);
  const requireMacroManage = user => {
    if (judgeDemo) throw notFound('Macro administration is unavailable in the judging demo');
    require(user, 'macro:manage');
  };
  const pathId = (raw, what) => { if (!ID.test(String(raw))) throw notFound(`${what} not found`); return String(raw); };

  // Macros
  async function ownMacro(user, raw) {
    const macro = await prisma.macro.findFirst({ where: { id: pathId(raw, 'Macro'), organizationId: user.organizationId } });
    if (!macro) throw notFound('Macro not found');
    return macro;
  }
  const uniqueTitle = err => { if (err?.code === 'P2002') throw conflict('A macro with this title already exists'); throw err; };

  app.get('/api/macros', async req => {
    const user = await currentUser(req);
    if (!can(user.role, 'macro:use')) requireMacroManage(user);
    const rows = await prisma.macro.findMany({ where: { organizationId: user.organizationId }, orderBy: { title: 'asc' } });
    return { items: rows.map(macroOut) };
  });
  app.post('/api/macros', async (req, reply) => {
    const user = await currentUser(req);
    requireMacroManage(user);
    const input = parse(MacroInput, req.body);
    const row = await prisma.macro.create({ data: { ...input, organizationId: user.organizationId, createdById: user.id } }).catch(uniqueTitle);
    return reply.code(201).send(macroOut(row));
  });
  app.post('/api/macros/:id', async req => {
    const user = await currentUser(req);
    requireMacroManage(user);
    const macro = await ownMacro(user, req.params.id);
    const input = parse(MacroUpdate, req.body);
    return macroOut(await prisma.macro.update({ where: { id: macro.id }, data: input }).catch(uniqueTitle));
  });
  app.delete('/api/macros/:id', async (req, reply) => {
    const user = await currentUser(req);
    requireMacroManage(user);
    const macro = await ownMacro(user, req.params.id);
    await prisma.macro.delete({ where: { id: macro.id } });
    return reply.code(204).send();
  });

  const MACRO_TICKET = { ...TICKET_INCLUDE, requester: true };
  app.get('/api/tickets/:id/macros', async req => {
    const user = await currentUser(req);
    const ticket = await visibleTicket(prisma, user, ticketId(req.params.id), MACRO_TICKET);
    require(user, 'macro:use');
    const rows = await prisma.macro.findMany({ where: { organizationId: user.organizationId } });
    const items = rows
      .map(m => ({ m, match: macroMatch(m, ticket.intent) }))
      .filter(x => x.match)
      .sort((a, b) => MATCH_RANK[a.match] - MATCH_RANK[b.match] || b.m.usageCount - a.m.usageCount || a.m.title.localeCompare(b.m.title))
      .map(({ m, match }) => ({ ...macroOut(m), rendered: renderMacro(m.body, { ticket, agent: user }), match }));
    return { items };
  });
  app.post('/api/tickets/:id/macros/:macroId/apply', async req => {
    const user = await currentUser(req);
    const id = ticketId(req.params.id);
    const ticket = await visibleTicket(prisma, user, id, MACRO_TICKET);
    require(user, 'macro:use');
    const macro = await ownMacro(user, req.params.macroId);
    const input = parse(ApplyMacroInput, req.body);
    const internal = input.internal ?? macro.internal;
    require(user, internal ? 'comment:internal' : 'comment:public');
    const body = input.body ?? renderMacro(macro.body, { ticket, agent: user });
    await prisma.$transaction(async tx => {
      await tx.ticketComment.create({ data: { ticketId: id, authorId: user.id, body, internal, createdAt: clock() } });
      await tx.macro.update({ where: { id: macro.id }, data: { usageCount: { increment: 1 } } });
      await event(tx, ticket, { type: 'COMMENT_ADDED', actorId: user.id, visibility: internal ? 'INTERNAL' : 'PUBLIC',
        message: `${internal ? 'Internal note' : 'Reply'} by ${user.name} (macro: ${macro.title})`, payload: { macroId: macro.id } });
    });
    return respond(prisma, user, id);
  });

  // CSAT
  app.post('/api/tickets/:id/csat', async req => {
    const user = await currentUser(req);
    const id = ticketId(req.params.id);
    const ticket = await visibleTicket(prisma, user, id, TICKET_INCLUDE);
    require(user, 'csat:submit');
    const { score, comment } = parse(CsatInput, req.body);
    if (!RESOLVED.includes(ticket.status)) throw conflict('You can rate a ticket once it is resolved');
    try {
      await prisma.$transaction(async tx => {
        await tx.csatResponse.create({ data: { organizationId: user.organizationId, ticketId: id, requesterId: user.id, score, comment, createdAt: clock() } });
        await event(tx, ticket, { type: 'CSAT_SUBMITTED', actorId: user.id, visibility: 'PUBLIC', message: `Rated ${score} of 5 by ${user.name}`, payload: { score } });
      });
    } catch (err) {
      if (err?.code === 'P2002') throw conflict('This ticket has already been rated');
      throw err;
    }
    return respond(prisma, user, id);
  });
  app.get('/api/insights/csat', async req => {
    const user = await currentUser(req);
    require(user, 'csat:read');
    const { days } = parse(CsatQuery, req.query);
    const to = clock();
    const from = new Date(to.getTime() - days * 86_400_000);
    const rows = await prisma.csatResponse.findMany({ where: { organizationId: user.organizationId, createdAt: { gte: from, lte: to } },
      include: { ticket: { select: { intent: true, title: true } } }, orderBy: { createdAt: 'desc' } });
    const avg = list => Math.round((list.reduce((s, r) => s + r.score, 0) / list.length) * 10) / 10;
    const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    const byFamily = new Map();
    for (const r of rows) {
      distribution[r.score]++;
      const f = family(r.ticket.intent);
      byFamily.set(f, [...(byFamily.get(f) ?? []), r]);
    }
    return {
      from: from.toISOString(), to: to.toISOString(), responses: rows.length, average: rows.length ? avg(rows) : null, distribution,
      byIntent: [...byFamily].map(([intent, list]) => ({ intent, responses: list.length, average: avg(list) }))
        .sort((a, b) => a.average - b.average || b.responses - a.responses),
      lowScores: rows.filter(r => r.score <= 2).slice(0, 10)
        .map(r => ({ ticketId: r.ticketId, title: r.ticket.title, score: r.score, comment: r.comment, intent: r.ticket.intent, at: iso(r.createdAt) })),
    };
  });

  // The public demo exposes neither webhook routes nor the outbound dispatcher.
  if (!dispatcher) return;

  // Webhooks (Lead only)
  async function ownWebhook(user, raw) {
    const hook = await prisma.webhook.findFirst({ where: { id: pathId(raw, 'Webhook'), organizationId: user.organizationId } });
    if (!hook) throw notFound('Webhook not found');
    return hook;
  }
  const LAST = { deliveries: { orderBy: { createdAt: 'desc' }, take: 1 } };
  const allowPrivate = Boolean(webhookOptions.allowPrivate);

  app.get('/api/webhooks', async req => {
    const user = await currentUser(req);
    require(user, 'webhook:manage');
    const rows = await prisma.webhook.findMany({ where: { organizationId: user.organizationId }, include: LAST, orderBy: { createdAt: 'asc' } });
    return { items: rows.map(webhookOut) };
  });
  app.post('/api/webhooks', async (req, reply) => {
    const user = await currentUser(req);
    require(user, 'webhook:manage');
    const input = parse(WebhookInput, req.body);
    const url = checkWebhookUrl(input.url, { allowPrivate });
    if (await prisma.webhook.count({ where: { organizationId: user.organizationId } }) >= MAX_WEBHOOKS) throw conflict(`At most ${MAX_WEBHOOKS} webhooks per organization`);
    const secret = `whsec_${randomBytes(24).toString('hex')}`;
    const row = await prisma.webhook.create({ data: { organizationId: user.organizationId, url, events: [...new Set(input.events)], secret, createdById: user.id }, include: LAST });
    return reply.code(201).send({ webhook: webhookOut(row), secret });
  });
  app.post('/api/webhooks/:id', async req => {
    const user = await currentUser(req);
    require(user, 'webhook:manage');
    const hook = await ownWebhook(user, req.params.id);
    const input = parse(WebhookUpdate, req.body);
    const data = { ...(input.url && { url: checkWebhookUrl(input.url, { allowPrivate }) }), ...(input.events && { events: [...new Set(input.events)] }),
      ...(input.active !== undefined && { active: input.active }) };
    return webhookOut(await prisma.webhook.update({ where: { id: hook.id }, data, include: LAST }));
  });
  app.delete('/api/webhooks/:id', async (req, reply) => {
    const user = await currentUser(req);
    require(user, 'webhook:manage');
    const hook = await ownWebhook(user, req.params.id);
    await prisma.webhook.delete({ where: { id: hook.id } });
    return reply.code(204).send();
  });
  app.get('/api/webhooks/:id/deliveries', async req => {
    const user = await currentUser(req);
    require(user, 'webhook:manage');
    const hook = await ownWebhook(user, req.params.id);
    const rows = await prisma.webhookDelivery.findMany({ where: { webhookId: hook.id }, orderBy: { createdAt: 'desc' }, take: 50 });
    return { items: rows.map(deliveryOut) };
  });
  app.post('/api/webhooks/:id/test', async req => {
    const user = await currentUser(req);
    require(user, 'webhook:manage');
    const hook = await ownWebhook(user, req.params.id);
    const org = await prisma.organization.findUnique({ where: { id: user.organizationId }, select: { slug: true } });
    return deliveryOut(await dispatcher.ping(hook, org.slug));
  });
}
