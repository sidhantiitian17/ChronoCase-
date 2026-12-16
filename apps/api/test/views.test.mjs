// Problem statement MVP-2 views: triage (unassigned) · my queue · by region · by intent · linked case.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { TicketList } from '@chronocase/shared';
import { setup } from './helpers.mjs';

let h;
before(async () => { h = await setup(); });
after(async () => h.close());

const list = async (who, qs) => (await h.call(who, 'GET', `/api/tickets?${qs}`, { status: 200, schema: TicketList })).body.items;

test('triage lists only unassigned open tickets, never escalated or closed ones', async () => {
  const items = await list('elena', 'view=triage');
  assert.ok(items.length > 0, 'seed has unassigned work');
  for (const t of items) {
    assert.equal(t.assignee, null);
    assert.ok(!['ESCALATED', 'RESOLVED', 'CLOSED'].includes(t.status), `${t.id} is ${t.status}`);
  }
});

test('by region filters on the agency region', async () => {
  const mea = await list('elena', 'view=all&region=MEA');
  const eu = await list('elena', 'view=all&region=EU');
  assert.ok(mea.length > 0 && eu.length > 0);
  assert.equal(new Set([...mea, ...eu].map(t => t.id)).size, mea.length + eu.length, 'no ticket is in both');
  const all = await list('elena', 'view=all');
  assert.equal(mea.length + eu.length, all.length);
  await h.call('elena', 'GET', '/api/tickets?view=all&region=MARS', { status: 400 });
});

test('requesters stay inside their agency whatever filters they send', async () => {
  const own = await list('dxb', 'view=all');
  const filtered = await list('dxb', 'view=triage&region=EU');
  for (const t of [...own, ...filtered]) assert.notEqual(t.bookingRef, undefined);
  const lon = await list('lon', 'view=all');
  const dxbIds = new Set(own.map(t => t.id));
  assert.ok(lon.every(t => !dxbIds.has(t.id)));
});

test('linked-case view: one booking reference returns every contact on it, agency scoped', async () => {
  const staff = await list('elena', 'view=all&bookingRef=tboh-77419');
  assert.ok(staff.length >= 2);
  assert.ok(staff.every(t => t.bookingRef === 'TBOH-77419'));
  const dxb = await list('dxb', 'view=all&bookingRef=TBOH-77419');
  const lon = await list('lon', 'view=all&bookingRef=TBOH-77419');
  assert.ok(dxb.length > 0 && lon.length > 0);
  assert.ok(dxb.every(a => !lon.some(b => b.id === a.id)), 'same reference, different agencies, never mixed');
});

test('lists are paged by Q-score with a full total, and pages never overlap', async () => {
  const page = async qs => (await h.call('elena', 'GET', `/api/tickets?${qs}`, { status: 200, schema: TicketList })).body;
  const whole = await page('view=all&limit=500');
  assert.equal(whole.items.length, whole.total, 'seed fits in one page of 500');
  assert.equal(whole.nextOffset, null);
  const first = await page('view=all&limit=3');
  assert.equal(first.total, whole.total);
  assert.deepEqual(first.items.map(t => t.id), whole.items.slice(0, 3).map(t => t.id));
  assert.equal(first.nextOffset, 3);
  const second = await page(`view=all&limit=3&offset=${first.nextOffset}`);
  assert.deepEqual(second.items.map(t => t.id), whole.items.slice(3, 6).map(t => t.id));
  for (let i = 1; i < whole.items.length; i++) {
    const [a, b] = [whole.items[i - 1], whole.items[i]];
    assert.ok(a.sla.qscore > b.sla.qscore || (a.sla.qscore === b.sla.qscore && a.id < b.id), `order at ${a.id}, ${b.id}`);
  }
  await h.call('elena', 'GET', '/api/tickets?view=all&limit=501', { status: 400 });
  await h.call('elena', 'GET', '/api/tickets?view=all&offset=-1', { status: 400 });
});

test('a status filter narrows a view and never widens it', async () => {
  const escalated = await list('elena', 'view=escalations');
  assert.ok(escalated.length > 0, 'seed has escalations');
  assert.deepEqual(await list('elena', 'view=escalations&status=OPEN'), [], 'escalations + OPEN is empty, not every OPEN ticket');
  assert.equal((await list('elena', 'view=escalations&status=ESCALATED')).length, escalated.length);
  for (const t of await list('elena', 'view=triage&status=CLOSED')) assert.fail(`triage showed closed ${t.id}`);
});
