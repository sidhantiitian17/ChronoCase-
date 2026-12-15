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
