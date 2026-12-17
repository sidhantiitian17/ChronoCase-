import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { FIXTURE } from '@chronocase/shared';
import { buildApp } from '../src/app.mjs';
import { makeClock } from '../src/clock.mjs';
import { seed } from '../src/seed.mjs';

test('judge mode leaves ticket macros and CSAT available but disables admin and simulation writes', async () => {
  assert.match(new URL(process.env.DATABASE_URL).pathname, /test/, 'use a disposable test database');
  const prisma = new PrismaClient();
  await seed(prisma);
  const app = await buildApp({ prisma, clock: makeClock(FIXTURE.now), jwtSecret: randomBytes(32).toString('hex'),
    judgeDemo: true, simulation: true, supplierLinks: { repliesEnabled: true } });
  async function login(email) {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email } });
    assert.equal(r.statusCode, 200);
    return { authorization: 'Bearer ' + r.json().token };
  }
  try {
    const lead = await login(FIXTURE.users.vikram);
    const agent = await login(FIXTURE.users.elena);
    for (const [method, url, expected] of [
      ['GET', '/api/webhooks', 404], ['POST', '/api/webhooks', 404],
      ['GET', '/api/macros', 404], ['POST', '/api/macros', 404],
      ['DELETE', '/api/macros/demo', 404], ['POST', '/api/sim/reset', 403],
      ['POST', '/api/sim/clock', 403], ['POST', '/api/sim/outages', 403], ['POST', '/api/ops/sla-sweep', 403],
    ]) {
      const r = await app.inject({ method, url, headers: lead, ...(method === 'POST' && { payload: {} }) });
      assert.equal(r.statusCode, expected, `${method} ${url}: ${r.body}`);
    }
    const sim = await app.inject({ url: '/api/sim', headers: lead });
    assert.deepEqual(sim.json().controls, { enabled: false, reset: false });
    const supplier = (await app.inject({ url: '/api/tickets/90213', headers: agent })).json().envelopes.find(e => e.kind === 'SUPPLIER');
    assert.ok(supplier);
    const links = await app.inject({ method: 'POST', url: '/api/envelopes/' + supplier.id + '/supplier-links', headers: agent });
    assert.equal(links.statusCode, 200);
    const url = '/api/supplier/threads/' + links.json().links[0].token;
    const thread = await app.inject({ url });
    assert.equal(thread.statusCode, 200);
    assert.equal(thread.json().canReply, false);
    assert.equal((await app.inject({ method: 'POST', url: url + '/messages', payload: { body: 'Read-only fixture' } })).statusCode, 403);
    const macros = await app.inject({ url: '/api/tickets/90213/macros', headers: agent });
    assert.equal(macros.statusCode, 200);
    const macro = macros.json().items[0];
    assert.ok(macro);
    assert.equal((await app.inject({ method: 'POST', url: '/api/tickets/90213/macros/' + macro.id + '/apply',
      headers: agent, payload: {} })).statusCode, 200);
    assert.equal((await app.inject({ method: 'POST', url: '/api/tickets/90213/status', headers: agent,
      payload: { to: 'RESOLVED' } })).statusCode, 200);
    const requester = await login(FIXTURE.users.lon);
    assert.equal((await app.inject({ method: 'POST', url: '/api/tickets/90213/csat', headers: requester,
      payload: { score: 4 } })).statusCode, 200);
    const csat = await app.inject({ url: '/api/insights/csat', headers: lead });
    assert.equal(csat.statusCode, 200);
    assert.equal(csat.json().responses, 1);
  } finally { await app.close(); await prisma.$disconnect(); }
});
