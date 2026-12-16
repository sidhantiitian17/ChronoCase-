import assert from 'node:assert/strict';
import test from 'node:test';
import { FIXTURE } from '@chronocase/shared';
import { apiClient } from './api-client.mjs';

const enabled = process.env.CHRONOCASE_DISPOSABLE_DB === '1';
const origin = new URL(process.env.DEMO_URL ?? 'http://127.0.0.1:3101');
if (enabled && (origin.protocol !== 'http:' || !['127.0.0.1','localhost','[::1]'].includes(origin.hostname))) {
  throw new Error('Live tests require a disposable loopback instance.');
}
const transport = (path, init) => fetch(new URL(path, origin), init);
async function actor(who) {
  const login = await apiClient({ transport }).login(FIXTURE.users[who]);
  return apiClient({ transport, token: login.token });
}

test('A+D through Next proxy, Fastify and Postgres: own history, isolation, SLA, escalate and claim', {skip:!enabled}, async () => {
  const dxb = await actor('dxb'), lon = await actor('lon'), agent = await actor('elena'), manager = await actor('priya');
  const created = await dxb.create({
    bookingRef: 'TBOH-774I9', title: 'Third refund: disposable test', priority: 'NORMAL',
    intent: 'REFUND::STATUS', lcd: FIXTURE.lcd, checkIn: FIXTURE.checkIn,
  });
  assert.ok(Number.isSafeInteger(created.id) && created.id > 0, "capture the created ID; a bulk seed advances the sequence");
  assert.deepEqual(created.linked.map(t => t.id), FIXTURE.priors);
  assert.equal(created.sla.slackMinutes, 180);
  assert.equal(created.sla.state, 'AT_RISK');
  assert.equal(created.dependencies, null);
  assert.deepEqual(created.envelopes, []);
  await assert.rejects(lon.detail(created.id), { status: 404 });
  assert.ok(!(await lon.list('mine', { bookingRef: created.bookingRef })).items.some(t => t.id === created.id));
  const detail = await agent.detail(created.id);
  assert.ok(detail.routing?.ruleId && detail.routing.reason);
  const escalated = await agent.escalate(created.id);
  assert.equal(escalated.queue, 'ESCALATIONS');
  const retry = await agent.escalate(created.id);
  assert.equal(retry.timeline.filter(e => e.type === 'ESCALATED').length, 1);
  assert.ok((await manager.list('escalations', { bookingRef: created.bookingRef })).items.some(t => t.id === created.id));
  const claimed = await manager.claim(created.id);
  assert.match(claimed.assignee.name,/Priya/);
  assert.equal((await manager.detail(created.id)).assignee.id, claimed.assignee.id);
});

test('C through Next proxy, Fastify and Postgres: transfer keeps envelope snapshots', {skip:!enabled}, async () => {
  const agent = await actor('elena'), requester = await actor('lon');
  const before = await agent.detail(90213);
  const roster = await agent.agents();
  const omar = roster.items.find(a => a.name.includes('Omar'));
  assert.ok(omar, 'expected synthetic agent Omar');
  const moved = await agent.transfer(90213, { queue:'MEA_OPS', assigneeId:omar.id, expectedVersion:before.version });
  assert.equal(moved.queue, 'MEA_OPS');
  assert.equal(moved.assignee.id, omar.id);
  assert.ok(moved.timeline.some(e=>e.type==='TRANSFERRED'));
  assert.deepEqual(moved.envelopes, before.envelopes);
  assert.deepEqual((await agent.detail(90213)).envelopes, before.envelopes);
  const created = await agent.openEnvelope(90213, {
    kind: 'SUPPLIER', subject: 'Synthetic supplier confirmation',
    to: ['desk@example.invalid'], cc: ['ops@example.invalid'], body: 'Synthetic message only',
  });
  const envelope = created.envelopes.find(e => e.subject === 'Synthetic supplier confirmation');
  assert.ok(envelope);
  const replied = await agent.replyEnvelope(envelope.id, { body: 'Synthetic follow-up only' });
  const responseThread = replied.envelopes.find(e => e.id === envelope.id);
  assert.deepEqual(responseThread.participants, envelope.participants);
  const followUp = responseThread.messages.find(m => m.body === 'Synthetic follow-up only');
  assert.deepEqual([...followUp.deliveredTo].sort(), ['desk@example.invalid', 'ops@example.invalid']);
  await agent.comment(90213, { body: 'Local verification note', internal: true });
  const requesterDetail = await requester.detail(90213);
  assert.deepEqual(requesterDetail.envelopes, []);
  assert.ok(!requesterDetail.comments.some(c => c.body === 'Local verification note'));
});

test('E through Next proxy, mounted engines and Postgres: examples open and export exceeds 3,000', {
  skip: !enabled || process.env.CHRONOCASE_TEST_ENGINES !== '1',
}, async () => {
  const lead = await actor('vikram'), requester = await actor('dxb');
  const health = await lead.health();
  assert.ok(['fastembed','hash-ngram'].includes(health.embedder.name));
  const report = await lead.themes({ limit: 8 });
  assert.ok(report.themes.length > 0 && report.total > 0);
  const example = report.themes.flatMap(t=>t.examples)[0];
  assert.ok(example, 'report has a real ticket example');
  assert.equal((await lead.detail(example.id)).id, example.id);
  const csv = await lead.exportCsv();
  const lines = (await csv.text()).trimEnd().split(/\r?\n/);
  assert.match(lines[0], /^id,booking_ref,agency_code,/);
  const idRows = lines.slice(1).filter(line => /^\d+,/.test(line));
  assert.ok(idRows.length >= 55_000, 'synthetic export row count: '+idRows.length);
  console.log('Synthetic CSV ticket rows:', idRows.length, 'similarity:', health.embedder.name);
  await assert.rejects(requester.exportCsv(), { status: 403 });
});

test('B through Next proxy, Fastify and Postgres: urgent regional routing, shift-aware owner, assign/unassign', {skip:!enabled}, async () => {
  const requester = await actor('dxb'), agent = await actor('elena');
  const created = await requester.create({ bookingRef:'TBOH-66001', title:'Urgent routing fixture', priority:'URGENT', intent:'AMENDMENT::DATE_CHANGE' });
  const routed = await agent.detail(created.id);
  assert.equal(routed.queue,'MEA_OPS');
  assert.ok(routed.assignee);
  const roster = (await agent.agents()).items;
  assert.ok(roster.some(a => a.id === routed.assignee.id && a.region === 'MEA' && a.onShift));
  assert.match(routed.routing.reason,/\bMEA\b/);
  assert.match(routed.routing.reason,/URGENT/);
  assert.match(routed.routing.reason,/on shift/i);
  const noOwner = await agent.assign(routed.id,{assigneeId:null,expectedVersion:routed.version});
  assert.equal(noOwner.assignee,null);
  const assigned = await agent.assign(routed.id,{assigneeId:routed.assignee.id,expectedVersion:noOwner.version});
  assert.equal(assigned.assignee.id,routed.assignee.id);
  assert.ok(assigned.timeline.some(e=>e.type==='UNASSIGNED'));
  const pending = await agent.setStatus(routed.id, { to: 'PENDING', expectedVersion: assigned.version });
  assert.equal(pending.status, 'PENDING');
  assert.equal((await agent.detail(routed.id)).status, 'PENDING');
});

test('paged live queues preserve totals and return distinct next-page rows', {
  skip: !enabled || process.env.CHRONOCASE_TEST_PAGINATION !== '1',
}, async () => {
  const lead = await actor('vikram');
  const first = await lead.list('all', { limit: 2 });
  assert.equal(first.items.length, 2);
  assert.equal(first.nextOffset, 2);
  assert.ok(first.total >= 55_000);
  const second = await lead.list('all', { limit: 2, offset: first.nextOffset });
  assert.equal(second.items.length, 2);
  assert.equal(second.total, first.total);
  assert.equal(second.nextOffset, 4);
  assert.equal(new Set([...first.items, ...second.items].map(ticket => ticket.id)).size, 4);
  assert.ok(first.items.at(-1).sla.qscore >= second.items[0].sla.qscore);
});
