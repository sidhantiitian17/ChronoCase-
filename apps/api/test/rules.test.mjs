// Contract rules: auth, permissions, transitions, validation and the problem-statement seed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { TicketDetail, TicketList, AgentList, UserPublic, LoginOutput } from '@chronocase/shared';
import { setup } from './helpers.mjs';

let h;
before(async () => { h = await setup(); });
after(async () => h.close());

test('sign-in', async () => {
  const ok = await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'priya.em@tbo.com' } });
  LoginOutput.parse(ok.json());
  await h.call(null, 'POST', '/api/auth/login', { body: { email: 'nobody@tbo.com' }, status: 401 });
  await h.call(null, 'POST', '/api/auth/login', { body: { email: 'not-an-email' }, status: 400 });
  await h.call(null, 'GET', '/api/tickets', { status: 401 });
  const bad = await h.app.inject({ method: 'GET', url: '/api/me', headers: { authorization: 'Bearer nonsense' } });
  assert.equal(bad.statusCode, 401);
  const me = await h.call('dxb', 'GET', '/api/me', { status: 200, schema: UserPublic });
  assert.equal(me.body.agency.code, 'DXB');
});

test('status flow and stale versions', async () => {
  const created = await h.call('tariq', 'POST', '/api/tickets', { status: 201, schema: TicketDetail,
    body: { bookingRef: 'TBOH-55501', title: 'Change guest name', agencyId: (await h.prisma.agency.findUnique({ where: { code: 'RUH' } })).id } });
  assert.equal(created.body.status, 'OPEN');
  assert.equal(created.body.intent.source, 'SUGGESTED');
  assert.equal(created.body.intent.code, 'AMENDMENT::NAME_CHANGE');
  const id = created.body.id;
  await h.call('tariq', 'POST', `/api/tickets/${id}/status`, { body: { to: 'CLOSED' }, status: 409 });
  await h.call('tariq', 'POST', `/api/tickets/${id}/status`, { body: { to: 'ESCALATED' }, status: 409 });
  await h.call('tariq', 'POST', `/api/tickets/${id}/status`, { body: { to: 'PENDING', expectedVersion: 99 }, status: 409 });
  const pending = await h.call('tariq', 'POST', `/api/tickets/${id}/status`, { body: { to: 'PENDING', expectedVersion: created.body.version }, status: 200, schema: TicketDetail });
  assert.equal(pending.body.status, 'PENDING');
  await h.call('tariq', 'POST', `/api/tickets/${id}/status`, { body: { to: 'OPEN' }, status: 200 });
  await h.call('tariq', 'POST', `/api/tickets/${id}/status`, { body: { to: 'RESOLVED' }, status: 200 });
  const closed = await h.call('tariq', 'POST', `/api/tickets/${id}/status`, { body: { to: 'CLOSED' }, status: 200, schema: TicketDetail });
  assert.equal(closed.body.status, 'CLOSED');
  await h.call('tariq', 'POST', `/api/tickets/${id}/escalate`, { body: {}, status: 409 });
  await h.call('vikram', 'POST', `/api/tickets/${id}/status`, { body: { to: 'OPEN' }, status: 403 });
});

test('intent override, assignment rules and comments', async () => {
  const over = await h.call('elena', 'POST', '/api/tickets/88110/intent', { body: { intent: 'REFUND::PARTIAL' }, status: 200, schema: TicketDetail });
  assert.deepEqual(over.body.intent, { code: 'REFUND::PARTIAL', source: 'OVERRIDE', confidence: null });
  await h.call('lon', 'POST', '/api/tickets/88110/intent', { body: { intent: 'REFUND::PARTIAL' }, status: 403 });
  const requester = await h.prisma.user.findUnique({ where: { email: 'agency.lon@britannia.co.uk' } });
  await h.call('elena', 'POST', '/api/tickets/88110/assign', { body: { assigneeId: requester.id }, status: 400 });
  await h.call('elena', 'POST', '/api/tickets/88110/assign', { body: { assigneeId: null, expectedVersion: 1 }, status: 409 });
  await h.call('lon', 'POST', '/api/tickets/88110/comments', { body: { body: 'secret', internal: true }, status: 403 });
  const reply = await h.call('lon', 'POST', '/api/tickets/88110/comments', { body: { body: 'Any news?' }, status: 200, schema: TicketDetail });
  assert.equal(reply.body.comments.at(-1).internal, false);
});

test('validation and ids', async () => {
  await h.call('dxb', 'POST', '/api/tickets', { body: { title: 'no ref' }, status: 400 });
  await h.call('elena', 'POST', '/api/tickets', { body: { bookingRef: 'TBOH-1', title: 'no agency' }, status: 400 });
  await h.call('dxb', 'GET', '/api/tickets/abc', { status: 404 });
  await h.call('dxb', 'GET', '/api/tickets/999999', { status: 404 });
  await h.call('dxb', 'GET', '/api/tickets?view=bogus', { status: 400 });
});

test('agents list is staff only and reflects shifts at 08:00 UTC', async () => {
  await h.call('dxb', 'GET', '/api/agents', { status: 403 });
  const { body } = await h.call('vikram', 'GET', '/api/agents', { status: 200, schema: AgentList });
  const byName = Object.fromEntries(body.items.map(a => [a.name, a]));
  assert.equal(byName['Tariq Al-Amin'].onShift, true);
  assert.equal(byName['Elena Rossi'].onShift, true);
  assert.equal(byName['Omar Haddad'].onShift, false);
});

test('problem-statement seed: risk states, EM queue, three agencies', async () => {
  const all = await h.call('vikram', 'GET', '/api/tickets?view=all', { status: 200, schema: TicketList });
  const byId = Object.fromEntries(all.body.items.map(t => [t.id, t]));
  assert.equal(byId[90211].sla.state, 'BREACHED');
  assert.equal(byId[90212].sla.state, 'AT_RISK');
  assert.equal(new Set(all.body.items.map(t => t.agency.code)).size, 3);
  assert.equal(all.body.items[0].id, 90211, 'breached ticket sorts first by Q-score');
  const esc = await h.call('priya', 'GET', '/api/tickets?view=escalations', { status: 200, schema: TicketList });
  assert.deepEqual(esc.body.items.map(t => t.id).sort(), [90211, 90214, 90215], 'the breached ticket was auto-escalated');
  const breached = await h.call('priya', 'GET', '/api/tickets/90211', { status: 200, schema: TicketDetail });
  assert.equal(breached.body.status, 'ESCALATED');
  assert.equal(breached.body.assignee, null);
  assert.match(breached.body.timeline.findLast(e => e.type === 'ESCALATED').message, /^Auto-escalated/);
});
