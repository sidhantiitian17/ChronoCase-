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
  assert.equal(created.id, FIXTURE.thirdContact);
  assert.deepEqual(created.linked.map(t => t.id), FIXTURE.priors);
  assert.equal(created.sla.slackMinutes, 180);
  assert.equal(created.sla.state, 'AT_RISK');
  assert.equal(created.dependencies, null);
  assert.deepEqual(created.envelopes, []);
  await assert.rejects(lon.detail(created.id), { status: 404 });
  assert.ok(!(await lon.list('mine')).items.some(t => t.id === created.id));
  const detail = await agent.detail(created.id);
  assert.ok(detail.routing?.ruleId && detail.routing.reason);
  const escalated = await agent.escalate(created.id);
  assert.equal(escalated.queue, 'ESCALATIONS');
  const retry = await agent.escalate(created.id);
  assert.equal(retry.timeline.filter(e => e.type === 'ESCALATED').length, 1);
  assert.ok((await manager.list('escalations')).items.some(t => t.id === created.id));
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
  assert.deepEqual((await requester.detail(90213)).envelopes, []);
});
