// Journey C: side-conversation recipients survive transfer and unassignment.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { TicketDetail } from '@chronocase/shared';
import { setup } from './helpers.mjs';

let h;
before(async () => { h = await setup(); });
after(async () => h.close());

test('seeded transferred ticket keeps its supplier and agency conversations', async () => {
  const { body } = await h.call('elena', 'GET', '/api/tickets/90213', { status: 200, schema: TicketDetail });
  assert.equal(body.assignee.name, 'Elena Rossi');
  assert.deepEqual(body.envelopes.map(e => e.kind), ['SUPPLIER', 'AGENCY']);
  const moved = body.timeline.find(e => e.type === 'TRANSFERRED');
  assert.match(moved.message, /^Transferred from MEA_OPS to EU_OPS, Tariq Al-Amin -> Elena Rossi/);
  const supplier = body.envelopes.find(e => e.kind === 'SUPPLIER');
  assert.deepEqual(supplier.participants.map(p => [p.role, p.email]),
    [['CC', 'contracts@hotelbeds.com'], ['TO', 'reservations@jumeirah-dubai.ae']]);
  assert.equal(supplier.messages.length, 3, 'two messages before the transfer, one after');
  assert.deepEqual(supplier.messages.at(-1).deliveredTo, supplier.messages[0].deliveredTo, 'same recipients after transfer');
});

test('reassign and unassign never change who a side conversation reaches', async () => {
  const opened = await h.call('elena', 'POST', '/api/tickets/88110/envelopes', { status: 200, schema: TicketDetail, body: {
    kind: 'SUPPLIER', subject: 'Refund on TBOH-77419', to: ['reservations@jumeirah-dubai.ae'], cc: ['contracts@hotelbeds.com', 'Contracts@Hotelbeds.com'],
    body: 'Please confirm the refund amount.' } });
  const envelope = opened.body.envelopes.at(-1);
  assert.equal(envelope.participants.length, 2, 'duplicate addresses are merged');
  assert.match(envelope.routingAddress, /^env-[a-z0-9]{10}@ops\.tbo\.com$/);
  const before = envelope.participants;

  const tariq = await h.prisma.user.findUnique({ where: { email: 'tariq.agent@tbo.com' } });
  const moved = await h.call('elena', 'POST', '/api/tickets/88110/assign', { status: 200, schema: TicketDetail, body: { assigneeId: tariq.id } });
  assert.equal(moved.body.assignee.name, 'Tariq Al-Amin');
  const cleared = await h.call('tariq', 'POST', '/api/tickets/88110/assign', { status: 200, schema: TicketDetail, body: { assigneeId: null } });
  assert.equal(cleared.body.assignee, null);

  const sent = await h.call('elena', 'POST', `/api/envelopes/${envelope.id}/messages`, { status: 200, schema: TicketDetail, body: { body: 'Any update?' } });
  const after = sent.body.envelopes.find(e => e.id === envelope.id);
  assert.deepEqual(after.participants, before);
  assert.deepEqual(after.messages.at(-1).deliveredTo, ['contracts@hotelbeds.com', 'reservations@jumeirah-dubai.ae']);
  const types = sent.body.timeline.map(e => e.type);
  assert.ok(types.includes('ASSIGNED') && types.includes('UNASSIGNED') && types.includes('ENVELOPE_MESSAGE'));
});

test('requesters cannot open side conversations', async () => {
  await h.call('lon', 'POST', '/api/tickets/88110/envelopes', { status: 403,
    body: { kind: 'AGENCY', subject: 'x', to: ['a@b.co'], body: 'x' } });
});

test('transfer moves the queue and owner but never the side-conversation recipients', async () => {
  const start = await h.call('elena', 'GET', '/api/tickets/90213', { status: 200, schema: TicketDetail });
  const before = start.body.envelopes.map(e => e.participants);
  const omar = await h.prisma.user.findUnique({ where: { email: 'omar.agent@tbo.com' } });
  const moved = await h.call('elena', 'POST', '/api/tickets/90213/transfer', { status: 200, schema: TicketDetail,
    body: { queue: 'MEA_OPS', assigneeId: omar.id, reason: 'Supplier desk is in Dubai', expectedVersion: start.body.version } });
  assert.equal(moved.body.queue, 'MEA_OPS');
  assert.equal(moved.body.assignee.name, 'Omar Haddad');
  assert.deepEqual(moved.body.envelopes.map(e => e.participants), before);
  const ev = moved.body.timeline.findLast(e => e.type === 'TRANSFERRED');
  assert.match(ev.message, /^Transferred from EU_OPS to MEA_OPS, Elena Rossi -> Omar Haddad: Supplier desk is in Dubai$/);
  await h.call('elena', 'POST', '/api/tickets/90213/transfer', { status: 409, body: { queue: 'EU_OPS', expectedVersion: start.body.version } });
  await h.call('lon', 'POST', '/api/tickets/90213/transfer', { status: 403, body: { queue: 'EU_OPS' } });
});
