import test from 'node:test';
import assert from 'node:assert/strict';
import { initial, personas, visible, related, create, change } from './fixture.mjs';
test('A: third DXB contact sees two DXB priors, not the same-reference LON case', () => {
  const tickets = create(initial, personas.dxb);
  const ticket = tickets.at(-1);
  assert.deepEqual(related(tickets, ticket).map(t => t.id), ['77417', '77418']);
  assert.ok(!visible(tickets, personas.lon).some(t => t.id === ticket.id));
});
test('D: named risk, manager handoff and claim are idempotent', () => {
  const tickets = create(initial, personas.dxb);
  assert.equal(tickets.at(-1).slackMinutes, 180);
  const escalated = change(tickets, '77419', personas.elena, 'escalate');
  assert.deepEqual(change(escalated, '77419', personas.elena, 'escalate'), escalated);
  assert.deepEqual(visible(escalated, personas.priya).map(t => t.id), ['77419']);
  const claimed = change(escalated, '77419', personas.priya, 'claim');
  assert.equal(claimed.at(-1).assignee, 'Priya');
  assert.deepEqual(change(claimed, '77419', personas.priya, 'claim'), claimed);
  assert.deepEqual(change(tickets, '77419', personas.dxb, 'escalate'), tickets);
});
test('C: transfers keep separate TO/CC, prior snapshots and role boundaries', async () => {
  const { getEnvelopes, transfer, recordPreview } = await import('./fixture.mjs');
  const before = recordPreview(initial, '88301', personas.elena, 'supplier-88301', 'Please confirm the refund.');
  const previous = before.find(t => t.id === '88301');
  const after = transfer(before, '88301', personas.elena).find(t => t.id === '88301');
  assert.equal(after.queue, 'SUPPLIER_DISPUTE');
  assert.deepEqual(getEnvelopes(after, personas.elena), getEnvelopes(previous, personas.elena));
  assert.deepEqual(after.envelopes[0].messages[0].deliveredToList, ['reservations@hotel.example', 'ops@partner.example']);
  assert.equal(after.envelopes[1].messages.length, 0);
  assert.deepEqual(getEnvelopes(after, personas.dxb), []);
  assert.deepEqual(transfer(initial, '88301', personas.dxb), initial);
  assert.deepEqual(recordPreview(initial, '88301', personas.dxb, 'supplier-88301', 'Unauthorized'), initial);
});
