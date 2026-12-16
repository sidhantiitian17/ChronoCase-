// Finance is a workflow step, not a login role: refunds reserve 2h of slack, staff toggle the hold.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { FIXTURE, TicketDetail } from '@chronocase/shared';
import { setup } from './helpers.mjs';

let h;
before(async () => { h = await setup(); });
after(async () => h.close());

const base = { title: 'Name correction', description: 'Lead guest name misspelt on voucher.', priority: 'NORMAL',
  lcd: FIXTURE.lcd, checkIn: FIXTURE.checkIn };

test('requesters cannot set internal dependency flags', async () => {
  const { body } = await h.call('dxb', 'POST', '/api/tickets', { status: 201, schema: TicketDetail,
    body: { ...base, bookingRef: 'TBOH-55501', intent: 'AMENDMENT::NAME_CHANGE', financePending: true, dmcPending: true } });
  assert.equal(body.sla.slackMinutes, 300, 'no Finance or DMC reserve was applied');
  const staffView = await h.call('elena', 'GET', `/api/tickets/${body.id}`, { status: 200, schema: TicketDetail });
  assert.deepEqual(staffView.body.dependencies, { financePending: false, dmcPending: false });
});

test('a refund starts with Finance pending, and clearing the hold returns the slack', async () => {
  const { body } = await h.call('dxb', 'POST', '/api/tickets', { status: 201, schema: TicketDetail,
    body: { ...base, bookingRef: 'TBOH-55502', title: 'Refund status', intent: 'REFUND::STATUS' } });
  assert.equal(body.sla.slackMinutes, 180);
  assert.equal(body.sla.state, 'AT_RISK');
  const cleared = await h.call('elena', 'POST', `/api/tickets/${body.id}/dependencies`, { status: 200, schema: TicketDetail,
    body: { financePending: false } });
  assert.deepEqual(cleared.body.dependencies, { financePending: false, dmcPending: false });
  assert.equal(cleared.body.sla.slackMinutes, 300);
  assert.equal(cleared.body.sla.state, 'HEALTHY');
  const ev = cleared.body.timeline.findLast(e => e.type === 'DEPENDENCY_CHANGED');
  assert.equal(ev.message, 'Finance cleared; slack now 300 min (HEALTHY)');
  assert.ok(cleared.body.timeline.some(e => e.type === 'SLA_CHANGED'));
  await h.call('dxb', 'POST', `/api/tickets/${body.id}/dependencies`, { status: 403, body: { financePending: true } });
  await h.call('elena', 'POST', `/api/tickets/${body.id}/dependencies`, { status: 400, body: {} });
});

test('moving a ticket into the FINANCE queue holds it, and moving it out returns it', async () => {
  const { body } = await h.call('dxb', 'POST', '/api/tickets', { status: 201, schema: TicketDetail,
    body: { ...base, bookingRef: 'TBOH-55503', intent: 'AMENDMENT::NAME_CHANGE' } });
  const start = await h.call('elena', 'GET', `/api/tickets/${body.id}`, { status: 200, schema: TicketDetail });
  if (start.body.status === 'NEW') await h.call('elena', 'POST', `/api/tickets/${body.id}/status`, { status: 200, body: { to: 'OPEN' } });
  const before = (await h.call('elena', 'GET', `/api/tickets/${body.id}`, { status: 200, schema: TicketDetail })).body;
  const held = await h.call('elena', 'POST', `/api/tickets/${body.id}/transfer`, { status: 200, schema: TicketDetail,
    body: { queue: 'FINANCE', reason: 'Refund sign-off needed' } });
  assert.equal(held.body.queue, 'FINANCE');
  assert.equal(held.body.status, 'PENDING');
  assert.deepEqual(held.body.dependencies, { financePending: true, dmcPending: false });
  assert.equal(held.body.sla.slackMinutes, before.sla.slackMinutes - 120);
  const back = await h.call('elena', 'POST', `/api/tickets/${body.id}/transfer`, { status: 200, schema: TicketDetail,
    body: { queue: before.queue, assigneeId: before.assignee?.id ?? null, reason: 'Finance approved' } });
  assert.equal(back.body.status, 'OPEN');
  assert.equal(back.body.dependencies.financePending, false);
  assert.equal(back.body.sla.slackMinutes, before.sla.slackMinutes);
  const types = back.body.timeline.map(e => e.type);
  assert.ok(types.filter(t => t === 'TRANSFERRED').length >= 2);
  assert.ok(types.filter(t => t === 'DEPENDENCY_CHANGED').length >= 2);
  const req = await h.call('dxb', 'GET', `/api/tickets/${body.id}`, { status: 200, schema: TicketDetail });
  assert.ok(req.body.timeline.every(e => e.visibility === 'PUBLIC'), 'requester sees only public entries');
  assert.equal(req.body.dependencies, null);
});

test('staff can filter the list by intent, at level 1 or level 2', async () => {
  const l1 = await h.call('elena', 'GET', '/api/tickets?view=all&intent=REFUND', { status: 200 });
  assert.ok(l1.body.items.length > 0);
  assert.ok(l1.body.items.every(t => t.intent.code.startsWith('REFUND::')));
  const l2 = await h.call('elena', 'GET', '/api/tickets?view=all&intent=REFUND::STATUS', { status: 200 });
  assert.ok(l2.body.items.every(t => t.intent.code === 'REFUND::STATUS'));
  await h.call('elena', 'GET', '/api/tickets?view=all&intent=refund;drop', { status: 400 });
});

test('contacts that arrive together on one booking each count as a repeat (no lost update)', async () => {
  const post = n => h.call('dxb', 'POST', '/api/tickets', { status: 201, schema: TicketDetail,
    body: { ...base, bookingRef: 'TBOH-55577', title: `Same booking, contact ${n}`, intent: 'AMENDMENT::NAME_CHANGE' } });
  await Promise.all([1, 2, 3, 4].map(post));
  const kase = await h.prisma.bookingCase.findFirst({ where: { bookingRef: 'TBOH-55577' }, include: { tickets: true } });
  assert.equal(kase.tickets.length, 4);
  assert.equal(kase.repeatCount, 4, 'stored repeat count matches the tickets on the case');
});
