// Journey D over time: regional calendar + Finance hold eat the slack, the band turns AT_RISK, then the
// sweep auto-escalates to the Escalation Manager queue before the cut-off. Uses the demo Simulation clock.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { FIXTURE, TicketDetail, SimState, SweepResult } from '@chronocase/shared';
import { randomBytes } from 'node:crypto';
import { setup } from './helpers.mjs';
import { buildApp } from '../src/app.mjs';
import { makeClock } from '../src/clock.mjs';

let h;
before(async () => { h = await setup(); });
after(async () => h.close());

test('journey D: calendar reserve, AT_RISK, then auto-escalation as the clock moves', async () => {
  // Thursday 08:00Z; LCD Friday 08:00Z. Dubai Friday starts Thursday 20:00Z, so 12h of the window are closed.
  const { body: created } = await h.call('dxb', 'POST', '/api/tickets', { status: 201, schema: TicketDetail, body: {
    bookingRef: 'TBOH-66001', title: 'Refund before Friday cut-off', description: 'Hotel cancelled; refund due before LCD.',
    priority: 'NORMAL', intent: 'REFUND::STATUS', lcd: '2026-12-18T08:00:00.000Z', checkIn: '2026-12-20T14:00:00.000Z' } });
  assert.equal(created.sla.holidayMinutes, 720);
  assert.equal(created.sla.closures[0].name, 'Weekend');
  assert.equal(created.sla.slackMinutes, 1440 - 720 - 120);
  assert.equal(created.sla.state, 'HEALTHY');

  const t14 = await h.call('tariq', 'POST', '/api/sim/clock', { status: 200, schema: SimState, body: { advanceMinutes: 6 * 60 } });
  assert.equal(t14.body.now, '2026-12-17T14:00:00.000Z');
  assert.ok(t14.body.sweep.slaChanged.includes(created.id));
  const atRisk = await h.call('tariq', 'GET', `/api/tickets/${created.id}`, { status: 200, schema: TicketDetail });
  assert.equal(atRisk.body.sla.state, 'AT_RISK');
  assert.equal(atRisk.body.status, 'OPEN');

  const t18 = await h.call('tariq', 'POST', '/api/sim/clock', { status: 200, schema: SimState, body: { now: '2026-12-17T18:00:00.000Z' } });
  assert.ok(t18.body.sweep.autoEscalated.includes(created.id));
  const escalated = await h.call('priya', 'GET', `/api/tickets/${created.id}`, { status: 200, schema: TicketDetail });
  assert.equal(escalated.body.status, 'ESCALATED');
  assert.equal(escalated.body.queue, 'ESCALATIONS');
  assert.equal(escalated.body.sla.state, 'BREACHED');
  assert.equal(escalated.body.timeline.filter(e => e.type === 'ESCALATED').length, 1);

  // Sweeping again changes nothing: auto-escalation is idempotent.
  const again = await h.call('priya', 'POST', '/api/ops/sla-sweep', { status: 200, schema: SweepResult });
  assert.deepEqual(again.body.autoEscalated, []);
  const requesterView = await h.call('dxb', 'GET', `/api/tickets/${created.id}`, { status: 200, schema: TicketDetail });
  assert.ok(requesterView.body.timeline.some(e => e.type === 'ESCALATED' && /^Auto-escalated/.test(e.message)));
});

test('a simulated EU desk outage reserves slack; reset restores the seed', async () => {
  await h.call('vikram', 'POST', '/api/sim/reset', { status: 200, schema: SimState }); // back to the fixture time
  const before = await h.call('elena', 'GET', '/api/tickets/88110', { status: 200, schema: TicketDetail });
  // 88110's deadline is Saturday 08:00Z; the EU weekend already covers its last 9h. A 3h Friday outage adds 180 min.
  const hoursBefore = h => new Date(Date.parse(before.body.sla.deadline) - h * 3600_000).toISOString();
  const sim = await h.call('elena', 'POST', '/api/sim/outages', { status: 200, schema: SimState,
    body: { region: 'EU', name: 'Supplier desk offline', start: hoursBefore(15), end: hoursBefore(12) } });
  assert.equal(sim.body.outages.length, 1);
  const after = await h.call('elena', 'GET', '/api/tickets/88110', { status: 200, schema: TicketDetail });
  assert.equal(after.body.sla.holidayMinutes - before.body.sla.holidayMinutes, 180);
  assert.equal(before.body.sla.slackMinutes - after.body.sla.slackMinutes, 180);
  assert.ok(after.body.sla.closures.some(c => c.name === 'Supplier desk offline'));

  await h.call('lon', 'POST', '/api/sim/clock', { status: 403, body: { advanceMinutes: 5 } });
  await h.call('elena', 'POST', '/api/sim/clock', { status: 400, body: { advanceMinutes: 5, now: FIXTURE.now } });
  await h.call('elena', 'POST', '/api/sim/clock', { status: 200, schema: SimState, body: { advanceMinutes: 90 } });
  await h.call('elena', 'POST', '/api/sim/reset', { status: 403 }); // reseeds everything: the Lead's alone
  const reset = await h.call('vikram', 'POST', '/api/sim/reset', { status: 200, schema: SimState });
  assert.equal(reset.body.now, FIXTURE.now);
  assert.deepEqual(reset.body.outages, []);
  const restored = await h.call('elena', 'GET', '/api/tickets/88110', { status: 200, schema: TicketDetail });
  assert.equal(restored.body.sla.slackMinutes, before.body.sla.slackMinutes);
});

test('with simulation off (the production default) nobody can move the clock, add outages or reset', async () => {
  const app = await buildApp({ prisma: h.prisma, clock: makeClock(FIXTURE.now), jwtSecret: randomBytes(32).toString('hex') });
  try {
    const token = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: FIXTURE.users.vikram } })).json().token;
    const call = (url, payload) => app.inject({ method: 'POST', url, payload, headers: { authorization: `Bearer ${token}` } });
    for (const [url, payload] of [['/api/sim/clock', { advanceMinutes: 5 }], ['/api/sim/reset', {}],
      ['/api/sim/outages', { region: 'EU', name: 'x', start: '2026-12-17T08:00:00Z', end: '2026-12-17T09:00:00Z' }]]) {
      const res = await call(url, payload);
      assert.equal(res.statusCode, 403, `${url}: ${res.body}`);
    }
    const state = await app.inject({ method: 'GET', url: '/api/sim', headers: { authorization: `Bearer ${token}` } });
    assert.deepEqual(SimState.parse(state.json()).controls, { enabled: false, reset: true });
  } finally {
    await app.close();
  }
});
