// Production behaviour around the routes: headers, CORS, error bodies, request ids, readiness,
// sign-in rate limit and the live-updates stream.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { ErrorBody, LiveEvent, Readiness, EventsTicket, FIXTURE } from '@chronocase/shared';
import { buildApp } from '../src/app.mjs';
import { makeClock } from '../src/clock.mjs';
import { visibleTo } from '../src/events.mjs';
import { setup } from './helpers.mjs';

let h;
before(async () => {
  h = await setup();
  h.app.get('/api/__boom', async () => { throw new Error('secret internal detail'); }); // test-only route
});
after(async () => { await h.close(); });

const login = async who => (await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: FIXTURE.users[who] } })).json().token;

test('every response carries security headers and a request id; a safe caller id is kept', async () => {
  const res = await h.app.inject({ method: 'GET', url: '/api/health' });
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['x-frame-options'], 'DENY');
  assert.equal(res.headers['referrer-policy'], 'no-referrer');
  assert.match(res.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.match(res.headers['x-request-id'], /^[0-9a-f-]{36}$/);
  const kept = await h.app.inject({ method: 'GET', url: '/api/health', headers: { 'x-request-id': 'support-123' } });
  assert.equal(kept.headers['x-request-id'], 'support-123');
  const replaced = await h.app.inject({ method: 'GET', url: '/api/health', headers: { 'x-request-id': 'bad id\nwith newline' } });
  assert.notEqual(replaced.headers['x-request-id'], 'bad id\nwith newline');
});

test('CORS answers only the configured web origin', async () => {
  const ok = await h.app.inject({ method: 'OPTIONS', url: '/api/tickets', headers: { origin: 'http://localhost:3000' } });
  assert.equal(ok.statusCode, 204);
  assert.equal(ok.headers['access-control-allow-origin'], 'http://localhost:3000');
  const other = await h.app.inject({ method: 'OPTIONS', url: '/api/tickets', headers: { origin: 'https://evil.example' } });
  assert.equal(other.statusCode, 403);
  assert.equal(other.headers['access-control-allow-origin'], undefined);
  const get = await h.app.inject({ method: 'GET', url: '/api/health', headers: { origin: 'https://evil.example' } });
  assert.equal(get.headers['access-control-allow-origin'], undefined);
});

test('errors always use the shared error body with a request id', async () => {
  const cases = [
    [{ method: 'GET', url: '/api/nope' }, 404, 'NOT_FOUND'],
    [{ method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'application/json' }, payload: '{bad json' }, 400, 'BAD_REQUEST'],
    [{ method: 'POST', url: '/api/auth/login', payload: { email: 'x@y.co', pad: 'a'.repeat(300 * 1024) } }, 413, 'PAYLOAD_TOO_LARGE'],
    [{ method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'application/xml' }, payload: '<a/>' }, 415, 'UNSUPPORTED_MEDIA_TYPE'],
    [{ method: 'GET', url: '/api/__boom' }, 500, 'INTERNAL'],
  ];
  for (const [req, status, code] of cases) {
    const res = await h.app.inject(req);
    assert.equal(res.statusCode, status, `${req.method} ${req.url}: ${res.body.slice(0, 200)}`);
    const body = ErrorBody.parse(res.json());
    assert.equal(body.error.code, code);
    assert.equal(body.error.requestId, res.headers['x-request-id']);
    assert.doesNotMatch(res.body, /secret internal detail/);
  }
});

test('readiness checks the database and turns 503 while stopping', async () => {
  const ready = await h.app.inject({ method: 'GET', url: '/api/ready' });
  assert.equal(ready.statusCode, 200);
  assert.deepEqual(Readiness.parse(ready.json()), { ok: true, checks: { database: true, shuttingDown: false } });

  const prisma = new PrismaClient();
  const app = await buildApp({ prisma, clock: makeClock(FIXTURE.now), jwtSecret: randomBytes(32).toString('hex') });
  app.markShuttingDown();
  const stopping = await app.inject({ method: 'GET', url: '/api/ready' });
  assert.equal(stopping.statusCode, 503);
  assert.equal(stopping.json().checks.shuttingDown, true);
  await app.close(); await prisma.$disconnect();
});

test('sign-in is rate limited per account and says when to retry', async () => {
  const prisma = new PrismaClient();
  const app = await buildApp({ prisma, clock: makeClock(FIXTURE.now), jwtSecret: randomBytes(32).toString('hex'),
    loginLimit: { perIp: 100, perEmail: 3, windowMs: 60_000 } });
  const attempt = email => app.inject({ method: 'POST', url: '/api/auth/login', payload: { email } });
  for (let i = 0; i < 3; i++) assert.equal((await attempt(FIXTURE.users.elena)).statusCode, 200);
  const limited = await attempt(FIXTURE.users.elena.toUpperCase());
  assert.equal(limited.statusCode, 429);
  assert.equal(ErrorBody.parse(limited.json()).error.code, 'RATE_LIMITED');
  assert.ok(Number(limited.headers['retry-after']) >= 1);
  assert.equal((await attempt(FIXTURE.users.tariq)).statusCode, 200, 'other accounts are not affected');
  await app.close(); await prisma.$disconnect();
});

test('an events ticket opens only the stream, never the API', async () => {
  const res = await h.call('elena', 'POST', '/api/events/ticket', { status: 200, schema: EventsTicket });
  assert.equal(res.body.expiresInSeconds, 60);
  const me = await h.app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${res.body.ticket}` } });
  assert.equal(me.statusCode, 401);
  const session = await h.app.inject({ method: 'GET', url: `/api/events?ticket=${await login('elena')}` });
  assert.equal(session.statusCode, 401, 'a session token is not accepted as an events ticket');
});

test('visibility rules: organization first, then the requester agency', () => {
  const dxb = { role: 'REQUESTER', organizationId: 'o1', agencyId: 'a1' };
  const agent = { role: 'AGENT', organizationId: 'o1', agencyId: null };
  const changed = { type: 'ticket.changed', organizationId: 'o1', agencyId: 'a2' };
  assert.equal(visibleTo(agent, changed), true);
  assert.equal(visibleTo(dxb, changed), false);
  assert.equal(visibleTo(dxb, { ...changed, agencyId: 'a1' }), true);
  assert.equal(visibleTo(agent, { ...changed, organizationId: 'o2' }), false);
  assert.equal(visibleTo(dxb, { type: 'refresh', organizationId: null }), true);
});

/** Opens the SSE stream on a real socket and collects parsed events. */
async function openStream(base, who) {
  const { ticket } = (await h.call(who, 'POST', '/api/events/ticket', { status: 200 })).body;
  const controller = new AbortController();
  const res = await fetch(`${base}/api/events?ticket=${encodeURIComponent(ticket)}`, { signal: controller.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const events = [];
  const decoder = new TextDecoder();
  let buffer = '';
  const pump = (async () => {
    try {
      for await (const chunk of res.body) {
        buffer += decoder.decode(chunk, { stream: true });
        let cut;
        while ((cut = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, cut); buffer = buffer.slice(cut + 2);
          const data = block.split('\n').find(l => l.startsWith('data: '));
          if (data) events.push(LiveEvent.parse(JSON.parse(data.slice(6))));
        }
      }
    } catch { /* aborted */ }
  })();
  return { events, close: async () => { controller.abort(); await pump; } };
}

const until = async (check, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return true; await new Promise(r => setTimeout(r, 25)); }
  return false;
};

test('live stream: writes reach the right viewers only, and the demo clock sends a refresh', async () => {
  const base = await h.app.listen({ port: 0, host: '127.0.0.1' });
  const agent = await openStream(base, 'tariq');
  const lon = await openStream(base, 'lon');
  const dxb = await openStream(base, 'dxb');
  await new Promise(r => setTimeout(r, 100));
  try {
    await h.call('elena', 'POST', '/api/tickets/90213/comments', { status: 200, body: { body: 'Supplier confirmed the refund.' } });
    assert.ok(await until(() => agent.events.some(e => e.type === 'ticket.changed' && e.ticketId === 90213)), 'agent sees it');
    assert.ok(await until(() => lon.events.some(e => e.type === 'ticket.changed' && e.ticketId === 90213)), 'its own agency sees it');
    const ev = agent.events.find(e => e.ticketId === 90213);
    assert.equal(ev.reason, 'comments');
    assert.equal(ev.status, 'PENDING');
    assert.equal(JSON.stringify(ev).includes('Supplier confirmed'), false, 'no ticket text on the wire');
    assert.equal(dxb.events.some(e => e.ticketId === 90213), false, 'another agency never sees it');

    await h.call('priya', 'POST', '/api/sim/clock', { status: 200, body: { advanceMinutes: 30 } });
    assert.ok(await until(() => dxb.events.some(e => e.type === 'refresh' && e.reason === 'clock')), 'everyone refreshes on a clock change');
  } finally {
    await Promise.all([agent.close(), lon.close(), dxb.close()]);
  }
});

test('the server refuses a missing, short or placeholder signing key', async () => {
  const prisma = new PrismaClient();
  for (const jwtSecret of [undefined, 'short', '<generate: openssl rand -hex 32>', 'please-change-me-please-change-me-123']) {
    await assert.rejects(buildApp({ prisma, clock: makeClock(FIXTURE.now), jwtSecret }), /JWT_SECRET/);
  }
  await prisma.$disconnect();
});
