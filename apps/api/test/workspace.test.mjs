// Stretch goals: macros with intent-aware suggestions, CSAT after resolve, signed webhooks.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import {
  FIXTURE, TicketDetail, Macro, MacroList, MacroSuggestions, CsatInsights, WebhookCreated, WebhookList, WebhookDeliveries,
  WebhookDelivery, WebhookPayload,
} from '@chronocase/shared';
import { setup } from './helpers.mjs';
import { checkWebhookUrl, isPrivateAddress } from '../src/workspace.mjs';

let h;
let receiver;
const received = [];
let answer = 200;
before(async () => {
  h = await setup();
  receiver = createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => { received.push({ headers: req.headers, body }); res.writeHead(answer).end(); });
  });
  await new Promise(r => receiver.listen(0, '127.0.0.1', r));
});
after(async () => { await h.close(); await new Promise(r => receiver.close(r)); });

/** Live events publish after the response is sent, so wait for the deliveries to arrive, then for them to be recorded. */
async function waitFor(check, ms = 5000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting for a webhook delivery');
    await new Promise(r => setTimeout(r, 20));
  }
  await new Promise(r => setTimeout(r, 30));
  await h.app.webhooksSettled();
}
const receiverUrl = () => `http://127.0.0.1:${receiver.address().port}/hooks`;
const base = { description: 'From the workspace tests.', priority: 'NORMAL', lcd: FIXTURE.lcd, checkIn: FIXTURE.checkIn };
let refSeq = 0;
async function newTicket(intent, who = 'dxb') {
  const { body } = await h.call(who, 'POST', '/api/tickets', { status: 201, schema: TicketDetail,
    body: { ...base, bookingRef: `TBOH-6${String(++refSeq).padStart(4, '0')}`, title: `Workspace ${intent}`, intent } });
  return body;
}
async function resolve(id) {
  const { body: now } = await h.call('elena', 'GET', `/api/tickets/${id}`, { status: 200 });
  if (now.status === 'NEW') await h.call('elena', 'POST', `/api/tickets/${id}/status`, { status: 200, body: { to: 'OPEN' } });
  return (await h.call('elena', 'POST', `/api/tickets/${id}/status`, { status: 200, schema: TicketDetail, body: { to: 'RESOLVED' } })).body;
}

// ---- Macros -------------------------------------------------------------------------------------

test('the demo tenant ships macros; staff can list them and requesters cannot', async () => {
  const { body } = await h.call('elena', 'GET', '/api/macros', { status: 200, schema: MacroList });
  assert.ok(body.items.length >= 5);
  await h.call('vikram', 'GET', '/api/macros', { status: 200, schema: MacroList });
  await h.call('dxb', 'GET', '/api/macros', { status: 403 });
});

test('suggestions rank exact intent first, then the family, then general replies, filled in for the ticket', async () => {
  const t = await newTicket('REFUND::SUPPLIER_PENALTY_WAIVER');
  const { body } = await h.call('elena', 'GET', `/api/tickets/${t.id}/macros`, { status: 200, schema: MacroSuggestions });
  const matches = body.items.map(m => m.match);
  assert.equal(matches[0], 'EXACT');
  assert.deepEqual([...matches].sort((a, b) => ['EXACT', 'FAMILY', 'GENERAL'].indexOf(a) - ['EXACT', 'FAMILY', 'GENERAL'].indexOf(b)), matches);
  assert.ok(matches.includes('FAMILY') && matches.includes('GENERAL'));
  assert.ok(!body.items.some(m => m.title === 'Date change confirmed'), 'macros for other intents are not offered');
  const top = body.items[0];
  assert.match(top.rendered, new RegExp(t.bookingRef));
  assert.match(top.rendered, /Elena Rossi/);
  assert.doesNotMatch(top.rendered, /\{\{/);
  await h.call('dxb', 'GET', `/api/tickets/${t.id}/macros`, { status: 403 });
  await h.call('vikram', 'GET', `/api/tickets/${t.id}/macros`, { status: 403 }); // the Lead manages macros but does not reply
});

test('applying a macro posts the reply, counts the use, and an edited body wins over the template', async () => {
  const t = await newTicket('AMENDMENT::DATE_CHANGE');
  const { body: sug } = await h.call('elena', 'GET', `/api/tickets/${t.id}/macros`, { status: 200, schema: MacroSuggestions });
  const macro = sug.items.find(m => m.title === 'Date change confirmed');
  const { body } = await h.call('elena', 'POST', `/api/tickets/${t.id}/macros/${macro.id}/apply`, { status: 200, schema: TicketDetail, body: {} });
  const last = body.comments.at(-1);
  assert.equal(last.body, macro.rendered);
  assert.equal(last.internal, false);
  assert.match(body.timeline.at(-1).message, /macro: Date change confirmed/);
  const edited = await h.call('elena', 'POST', `/api/tickets/${t.id}/macros/${macro.id}/apply`, { status: 200, schema: TicketDetail, body: { body: 'Edited by hand.' } });
  assert.equal(edited.body.comments.at(-1).body, 'Edited by hand.');
  const after = (await h.call('elena', 'GET', '/api/macros', { status: 200 })).body.items.find(m => m.id === macro.id);
  assert.equal(after.usageCount, macro.usageCount + 2);
  // The requester sees the public reply.
  const mine = await h.call('dxb', 'GET', `/api/tickets/${t.id}`, { status: 200, schema: TicketDetail });
  assert.ok(mine.body.comments.some(c => c.body === 'Edited by hand.'));
});

test('an internal macro stays internal and is hidden from the requester', async () => {
  const t = await newTicket('VOUCHER_CHECKIN::NOT_FOUND');
  const { body: sug } = await h.call('elena', 'GET', `/api/tickets/${t.id}/macros`, { status: 200, schema: MacroSuggestions });
  const note = sug.items.find(m => m.internal);
  assert.ok(note, 'an internal macro is offered for voucher tickets');
  await h.call('elena', 'POST', `/api/tickets/${t.id}/macros/${note.id}/apply`, { status: 200, body: {} });
  const mine = await h.call('dxb', 'GET', `/api/tickets/${t.id}`, { status: 200, schema: TicketDetail });
  assert.ok(!mine.body.comments.some(c => c.body === note.rendered));
});

test('only the Lead manages macros, titles are unique, and other tenants never see them', async () => {
  const input = { title: 'Workspace test macro', body: 'Hello {{requester.name}}, about {{unknown.key}}.', intents: ['TECH_ISSUE'] };
  await h.call('elena', 'POST', '/api/macros', { status: 403, body: input });
  const { body: created } = await h.call('vikram', 'POST', '/api/macros', { status: 201, schema: Macro, body: input });
  await h.call('vikram', 'POST', '/api/macros', { status: 409, body: input });
  await h.call('vikram', 'POST', '/api/macros', { status: 400, body: { ...input, title: 'Bad intent', intents: ['NOT_AN_INTENT'] } });
  const { body: updated } = await h.call('vikram', 'POST', `/api/macros/${created.id}`, { status: 200, schema: Macro, body: { intents: ['TECH_ISSUE::PORTAL_ERROR'] } });
  assert.deepEqual(updated.intents, ['TECH_ISSUE::PORTAL_ERROR']);
  const t = await newTicket('TECH_ISSUE::PORTAL_ERROR');
  const sug = (await h.call('elena', 'GET', `/api/tickets/${t.id}/macros`, { status: 200 })).body.items.find(m => m.id === created.id);
  assert.equal(sug.match, 'EXACT');
  assert.match(sug.rendered, /\{\{unknown\.key\}\}/, 'unknown placeholders stay as written');
  // Another organization's macro is invisible and cannot be applied.
  const other = await h.prisma.organization.create({ data: { id: 'org_ws_other', slug: 'ws-other', name: 'Other' } });
  const foreign = await h.prisma.macro.create({ data: { organizationId: other.id, title: 'Foreign', body: 'x', intents: [] } });
  await h.call('elena', 'POST', `/api/tickets/${t.id}/macros/${foreign.id}/apply`, { status: 404, body: {} });
  await h.call('vikram', 'POST', `/api/macros/${foreign.id}`, { status: 404, body: { title: 'Mine now' } });
  assert.ok(!(await h.call('elena', 'GET', '/api/macros', { status: 200 })).body.items.some(m => m.id === foreign.id));
  await h.call('elena', 'DELETE', `/api/macros/${created.id}`, { status: 403 });
  const del = await h.app.inject({ method: 'DELETE', url: `/api/macros/${created.id}`, headers: { authorization: `Bearer ${await loginToken('vikram')}` } });
  assert.equal(del.statusCode, 204);
  await h.call('vikram', 'POST', `/api/macros/${created.id}`, { status: 404, body: { title: 'Gone' } });
});

async function loginToken(who) {
  const res = await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: FIXTURE.users[who] } });
  return res.json().token;
}

// ---- CSAT ---------------------------------------------------------------------------------------

test('a requester rates a resolved ticket once; the rating shows on the ticket and its timeline', async () => {
  const t = await newTicket('REFUND::STATUS');
  assert.equal(t.csatEligible, false);
  await h.call('dxb', 'POST', `/api/tickets/${t.id}/csat`, { status: 409, body: { score: 5 } }); // not resolved yet
  const resolved = await resolve(t.id);
  assert.equal(resolved.csatEligible, false, 'staff never see the rating prompt');
  const before = await h.call('dxb', 'GET', `/api/tickets/${t.id}`, { status: 200, schema: TicketDetail });
  assert.equal(before.body.csatEligible, true);
  await h.call('dxb', 'POST', `/api/tickets/${t.id}/csat`, { status: 400, body: { score: 6 } });
  await h.call('elena', 'POST', `/api/tickets/${t.id}/csat`, { status: 403, body: { score: 5 } });
  await h.call('lon', 'POST', `/api/tickets/${t.id}/csat`, { status: 404, body: { score: 1 } }); // another agency
  const { body } = await h.call('dxb', 'POST', `/api/tickets/${t.id}/csat`, { status: 200, schema: TicketDetail, body: { score: 2, comment: 'Took too long.' } });
  assert.equal(body.csat.score, 2);
  assert.equal(body.csatEligible, false);
  assert.equal(body.timeline.at(-1).type, 'CSAT_SUBMITTED');
  await h.call('dxb', 'POST', `/api/tickets/${t.id}/csat`, { status: 409, body: { score: 5 } });
  const staff = await h.call('elena', 'GET', `/api/tickets/${t.id}`, { status: 200, schema: TicketDetail });
  assert.equal(staff.body.csat.comment, 'Took too long.');
});

test('CSAT insights: average, distribution, by intent family and low scores, for the Lead and Escalation Manager', async () => {
  const t1 = await newTicket('AMENDMENT::NAME_CHANGE');
  await resolve(t1.id);
  await h.call('dxb', 'POST', `/api/tickets/${t1.id}/csat`, { status: 200, body: { score: 5 } });
  const { body } = await h.call('vikram', 'GET', '/api/insights/csat?days=30', { status: 200, schema: CsatInsights });
  assert.ok(body.responses >= 2);
  assert.equal(Object.values(body.distribution).reduce((a, b) => a + b, 0), body.responses);
  assert.ok(body.byIntent.some(r => r.intent === 'AMENDMENT'));
  assert.ok(body.lowScores.some(r => r.comment === 'Took too long.'));
  await h.call('priya', 'GET', '/api/insights/csat', { status: 200, schema: CsatInsights });
  await h.call('elena', 'GET', '/api/insights/csat', { status: 403 });
  await h.call('dxb', 'GET', '/api/insights/csat', { status: 403 });
  await h.call('vikram', 'GET', '/api/insights/csat?days=0', { status: 400 });
});

// ---- Webhooks -----------------------------------------------------------------------------------

test('webhook URLs must be https on a public host unless private delivery is allowed', () => {
  assert.throws(() => checkWebhookUrl('http://example.com/x'), /https/);
  assert.throws(() => checkWebhookUrl('https://127.0.0.1/x'), /public host/);
  assert.throws(() => checkWebhookUrl('https://localhost/x'), /public host/);
  assert.throws(() => checkWebhookUrl('https://user:pw@example.com/x'), /user name/);
  assert.equal(checkWebhookUrl('https://hooks.example.com/x'), 'https://hooks.example.com/x');
  assert.equal(checkWebhookUrl('http://127.0.0.1:9/x', { allowPrivate: true }), 'http://127.0.0.1:9/x');
  for (const a of ['10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', '::ffff:127.0.0.1']) assert.ok(isPrivateAddress(a), a);
  for (const a of ['8.8.8.8', '2606:4700::1111']) assert.ok(!isPrivateAddress(a), a);
});

test('only the Lead manages webhooks; the secret is shown once', async () => {
  await h.call('elena', 'GET', '/api/webhooks', { status: 403 });
  await h.call('elena', 'POST', '/api/webhooks', { status: 403, body: { url: receiverUrl() } });
  await h.call('vikram', 'POST', '/api/webhooks', { status: 400, body: { url: 'not a url' } });
  await h.call('vikram', 'POST', '/api/webhooks', { status: 400, body: { url: receiverUrl(), events: ['ticket.deleted'] } });
  const { body } = await h.call('vikram', 'POST', '/api/webhooks', { status: 201, schema: WebhookCreated, body: { url: receiverUrl(), events: ['ticket.created'] } });
  assert.match(body.secret, /^whsec_[0-9a-f]{48}$/);
  const list = await h.call('vikram', 'GET', '/api/webhooks', { status: 200, schema: WebhookList });
  assert.ok(list.body.items.some(w => w.id === body.webhook.id));
  assert.doesNotMatch(JSON.stringify(list.body), /whsec_/);
  const del = await h.app.inject({ method: 'DELETE', url: `/api/webhooks/${body.webhook.id}`, headers: { authorization: `Bearer ${await loginToken('vikram')}` } });
  assert.equal(del.statusCode, 204);
});

test('ticket events are delivered signed, with retries recorded, and only for subscribed events', async () => {
  received.length = 0;
  const { body } = await h.call('vikram', 'POST', '/api/webhooks', { status: 201, schema: WebhookCreated, body: { url: receiverUrl() } });
  const { webhook, secret } = body;
  const t = await newTicket('TECH_ISSUE::XML_SYNC');
  await waitFor(() => received.some(r => r.headers['x-chronocase-event'] === 'ticket.created'));
  const created = received.find(r => r.headers['x-chronocase-event'] === 'ticket.created');
  assert.ok(created, 'ticket.created arrived');
  const payload = WebhookPayload.parse(JSON.parse(created.body));
  assert.equal(payload.ticket.id, t.id);
  assert.equal(payload.organization, 'tbo');
  assert.doesNotMatch(created.body, /From the workspace tests/, 'ticket text is not sent');
  const expected = `sha256=${createHmac('sha256', secret).update(`${created.headers['x-chronocase-timestamp']}.${created.body}`).digest('hex')}`;
  assert.equal(created.headers['x-chronocase-signature'], expected);

  // An update, answered with a 500 three times, is retried and recorded as failed.
  answer = 500;
  received.length = 0;
  await h.call('elena', 'POST', `/api/tickets/${t.id}/comments`, { status: 200, body: { body: 'Looking into it.' } });
  await waitFor(() => received.filter(r => r.headers['x-chronocase-event'] === 'ticket.updated').length >= 3);
  assert.equal(received.filter(r => r.headers['x-chronocase-event'] === 'ticket.updated').length, 3);
  const { body: log } = await h.call('vikram', 'GET', `/api/webhooks/${webhook.id}/deliveries`, { status: 200, schema: WebhookDeliveries });
  assert.equal(log.items[0].status, 'FAILED');
  assert.equal(log.items[0].attempts, 3);
  assert.equal(log.items[0].responseStatus, 500);
  assert.equal(log.items.find(d => d.event === 'ticket.created').status, 'SUCCEEDED');
  answer = 200;

  // Pausing the webhook stops deliveries; the test ping still works.
  await h.call('vikram', 'POST', `/api/webhooks/${webhook.id}`, { status: 200, body: { active: false } });
  received.length = 0;
  await newTicket('TECH_ISSUE::XML_SYNC');
  await new Promise(r => setTimeout(r, 300));
  await h.app.webhooksSettled();
  assert.equal(received.length, 0);
  const ping = await h.call('vikram', 'POST', `/api/webhooks/${webhook.id}/test`, { status: 200, schema: WebhookDelivery });
  assert.equal(ping.body.status, 'SUCCEEDED');
  assert.equal(received.at(-1).headers['x-chronocase-event'], 'ping');
});
