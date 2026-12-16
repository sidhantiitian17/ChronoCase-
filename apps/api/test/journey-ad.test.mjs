// Journeys A + D, as agreed with the web app: linked third contact, agency isolation, escalation and claim.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { FIXTURE, TicketDetail, TicketList } from '@chronocase/shared';
import { setup } from './helpers.mjs';

let h;
before(async () => { h = await setup(); });
after(async () => h.close());

const ids = list => list.items.map(t => t.id).sort((a, b) => a - b);

test('A+D end to end', async t => {
  await t.test('DXB requester sees only its own history on TBOH-77419', async () => {
    const { body } = await h.call('dxb', 'GET', '/api/tickets?bookingRef=TBOH-77419', { status: 200, schema: TicketList });
    assert.deepEqual(ids(body), FIXTURE.priors);
  });

  let created;
  await t.test('third contact with an OCR typo links to both priors and is at risk', async () => {
    const { body } = await h.call('dxb', 'POST', '/api/tickets', { status: 201, schema: TicketDetail, body: {
      bookingRef: 'TBOH-774I9', title: 'Third contact on outstanding refund', description: 'Customer still waiting for the refund.',
      priority: 'NORMAL', intent: 'REFUND::STATUS', lcd: FIXTURE.lcd, checkIn: FIXTURE.checkIn } });
    created = body;
    assert.equal(body.id, FIXTURE.thirdContact);
    assert.equal(body.bookingRef, FIXTURE.bookingRef);
    assert.deepEqual(body.linked.map(l => l.id), FIXTURE.priors);
    assert.equal(body.repeatCount, 3);
    assert.equal(body.sla.slackMinutes, FIXTURE.expectedSlackMinutes);
    assert.equal(body.sla.state, FIXTURE.expectedSla);
    assert.equal(body.intent.source, 'SELECTED');
    assert.equal(body.routing, null, 'requesters never see routing reasons');
    assert.equal(body.dependencies, null, 'requesters never see internal workflow flags');
    assert.ok(body.timeline.every(e => e.visibility === 'PUBLIC'));
    assert.ok(body.timeline.some(e => e.type === 'LINKED'));
  });

  await t.test('LON requester cannot see DXB tickets on the same reference', async () => {
    await h.call('lon', 'GET', `/api/tickets/${FIXTURE.thirdContact}`, { status: 404 });
    const { body } = await h.call('lon', 'GET', '/api/tickets?bookingRef=TBOH-77419', { status: 200, schema: TicketList });
    assert.deepEqual(ids(body), [FIXTURE.otherAgencyTicket]);
    assert.ok(body.items.every(i => i.agency.code === 'LON'));
  });

  await t.test('agents see the routing rule and reason', async () => {
    const { body } = await h.call('elena', 'GET', `/api/tickets/${FIXTURE.thirdContact}`, { status: 200, schema: TicketDetail });
    assert.equal(body.routing.ruleId, 'R-102');
    assert.match(body.routing.reason, /MEA_OPS/);
    assert.equal(body.queue, 'MEA_OPS');
    assert.equal(body.status, 'OPEN');
  });

  await t.test('requesters cannot escalate', async () => {
    await h.call('dxb', 'POST', `/api/tickets/${FIXTURE.thirdContact}/escalate`, { body: {}, status: 403 });
  });

  await t.test('escalation is idempotent', async () => {
    const first = await h.call('elena', 'POST', `/api/tickets/${FIXTURE.thirdContact}/escalate`, { body: { reason: 'Third contact, cutoff today' }, status: 200, schema: TicketDetail });
    assert.equal(first.body.status, 'ESCALATED');
    assert.equal(first.body.queue, 'ESCALATIONS');
    assert.equal(first.body.assignee, null);
    const again = await h.call('elena', 'POST', `/api/tickets/${FIXTURE.thirdContact}/escalate`, { body: {}, status: 200, schema: TicketDetail });
    assert.equal(again.body.version, first.body.version);
    assert.equal(again.body.timeline.filter(e => e.type === 'ESCALATED').length, 1);
  });

  await t.test('Escalation Manager sees it in the queue and claims it; reload keeps the owner', async () => {
    const queue = await h.call('priya', 'GET', '/api/tickets?view=escalations', { status: 200, schema: TicketList });
    assert.ok(queue.body.items.some(i => i.id === FIXTURE.thirdContact));
    await h.call('elena', 'POST', `/api/tickets/${FIXTURE.thirdContact}/claim`, { status: 403 });
    const claimed = await h.call('priya', 'POST', `/api/tickets/${FIXTURE.thirdContact}/claim`, { status: 200, schema: TicketDetail });
    assert.equal(claimed.body.assignee.name, 'Priya Nair');
    const again = await h.call('priya', 'POST', `/api/tickets/${FIXTURE.thirdContact}/claim`, { status: 200 });
    assert.equal(again.body.version, claimed.body.version);
    const reload = await h.call('priya', 'GET', `/api/tickets/${FIXTURE.thirdContact}`, { status: 200, schema: TicketDetail });
    assert.equal(reload.body.assignee.name, 'Priya Nair');
    const mine = await h.call('priya', 'GET', '/api/tickets?view=mine', { status: 200, schema: TicketList });
    assert.ok(mine.body.items.some(i => i.id === FIXTURE.thirdContact));
  });

  await t.test('requester never sees internal notes or side conversations', async () => {
    await h.call('elena', 'POST', `/api/tickets/${FIXTURE.thirdContact}/comments`, { body: { body: 'Finance reserve confirmed', internal: true }, status: 200 });
    await h.call('elena', 'POST', `/api/tickets/${FIXTURE.thirdContact}/envelopes`, { status: 200, schema: TicketDetail,
      body: { kind: 'SUPPLIER', subject: 'Refund on TBOH-77419', to: ['refunds@jumeirah-dubai.ae'], body: 'Please confirm the refund date.' } });
    const { body } = await h.call('dxb', 'GET', `/api/tickets/${FIXTURE.thirdContact}`, { status: 200, schema: TicketDetail });
    assert.equal(body.comments.filter(c => c.internal).length, 0);
    assert.deepEqual(body.envelopes, []);
    assert.ok(body.timeline.every(e => e.visibility === 'PUBLIC'));
    assert.ok(body.timeline.some(e => e.type === 'CLAIMED'));
    assert.ok(created);
  });
});
