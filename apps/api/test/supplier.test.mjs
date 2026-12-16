// Supplier reply links: signed, expiring, one thread per link, no session.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { SupplierLinks, SupplierThread, TicketDetail, FIXTURE } from '@chronocase/shared';
import { setup } from './helpers.mjs';
import { buildApp } from '../src/app.mjs';
import { makeClock } from '../src/clock.mjs';
import { supplierLinkSigner } from '../src/supplier.mjs';

let h;
let supplierEnvelope;
let agencyEnvelope;
before(async () => {
  h = await setup();
  const { body } = await h.call('elena', 'GET', '/api/tickets/90213', { status: 200, schema: TicketDetail });
  supplierEnvelope = body.envelopes.find(e => e.kind === 'SUPPLIER');
  agencyEnvelope = body.envelopes.find(e => e.kind === 'AGENCY');
});
after(async () => h.close());

const issue = async (who = 'elena', id = supplierEnvelope.id, status = 200) =>
  (await h.call(who, 'POST', `/api/envelopes/${id}/supplier-links`, { status, schema: SupplierLinks })).body;

test('staff issue one link per pinned supplier recipient; requesters and agency threads cannot', async () => {
  const links = await issue();
  assert.deepEqual(links.links.map(l => [l.role, l.email]), [['CC', 'contracts@hotelbeds.com'], ['TO', 'reservations@jumeirah-dubai.ae']]);
  for (const l of links.links) assert.equal(l.path, `/supplier/${l.token}`);
  assert.ok(new Date(links.expiresAt) > new Date(FIXTURE.now));
  await h.call('lon', 'POST', `/api/envelopes/${supplierEnvelope.id}/supplier-links`, { status: 403 });
  await h.call('elena', 'POST', `/api/envelopes/${agencyEnvelope.id}/supplier-links`, { status: 400 });
  await h.call('elena', 'POST', '/api/envelopes/nope/supplier-links', { status: 404 });
});

test('a link opens that one thread with its pinned recipients, with no session', async () => {
  const [cc] = (await issue()).links;
  const res = await h.app.inject({ method: 'GET', url: `/api/supplier/threads/${cc.token}` });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.headers['cache-control'], 'no-store');
  const thread = SupplierThread.parse(res.json());
  assert.equal(thread.bookingRef, 'TBOH-90213');
  assert.deepEqual(thread.you, { email: 'contracts@hotelbeds.com', role: 'CC' });
  assert.deepEqual(thread.recipients.map(r => r.email), ['contracts@hotelbeds.com', 'reservations@jumeirah-dubai.ae']);
  assert.equal(thread.messages.length, 3);
  assert.match(thread.replyTo, /^env-[a-z0-9]+@ops\.tbo\.com$/);
  assert.equal(thread.canReply, true);
  assert.equal(JSON.stringify(thread).includes('Elena'), false, 'no staff names or internal data');
});

test('a wrong, tampered, expired or foreign token is a plain 404', async () => {
  const [cc] = (await issue()).links;
  const [v, body, sig] = cc.token.split('.');
  const flipped = `${v}.${body}.${sig.slice(0, -2)}${sig.endsWith('AA') ? 'BB' : 'AA'}`;
  const otherKey = supplierLinkSigner(randomBytes(32).toString('hex'));
  const participant = await h.prisma.envelopeParticipant.findFirst({ where: { envelopeId: supplierEnvelope.id } });
  const agencyParticipant = await h.prisma.envelopeParticipant.findFirst({ where: { envelopeId: agencyEnvelope.id } });
  const signer = supplierLinkSigner('x'.repeat(40)); // not the app's key
  for (const token of ['nope', 'v1.a.b', flipped, `v2.${body}.${sig}`,
    otherKey.sign({ participantId: participant.id, envelopeId: supplierEnvelope.id, expiresAt: new Date(Date.now() + 3600_000) }),
    signer.sign({ participantId: agencyParticipant.id, envelopeId: agencyEnvelope.id, expiresAt: new Date(Date.now() + 3600_000) })]) {
    const res = await h.app.inject({ method: 'GET', url: `/api/supplier/threads/${encodeURIComponent(token)}` });
    assert.equal(res.statusCode, 404, token);
    assert.deepEqual(res.json().error.code, 'NOT_FOUND');
    const post = await h.app.inject({ method: 'POST', url: `/api/supplier/threads/${encodeURIComponent(token)}/messages`, payload: { body: 'x' } });
    assert.equal(post.statusCode, 404);
  }
});

test('a supplier reply lands in the thread for staff, with recipients unchanged', async () => {
  const [, to] = (await issue()).links;
  const before = (await h.call('elena', 'GET', '/api/tickets/90213', { status: 200 })).body.envelopes.find(e => e.kind === 'SUPPLIER');
  const bad = await h.app.inject({ method: 'POST', url: `/api/supplier/threads/${to.token}/messages`, payload: { body: '   ' } });
  assert.equal(bad.statusCode, 400);
  const res = await h.app.inject({ method: 'POST', url: `/api/supplier/threads/${to.token}/messages`, payload: { body: 'Upgrade confirmed for tonight.' } });
  assert.equal(res.statusCode, 201, res.body);
  const thread = SupplierThread.parse(res.json());
  const mine = thread.messages.at(-1);
  assert.equal(mine.fromYou, true);
  assert.equal(mine.from, 'reservations@jumeirah-dubai.ae');
  assert.deepEqual(mine.deliveredTo, [thread.replyTo]);

  const after = (await h.call('elena', 'GET', '/api/tickets/90213', { status: 200, schema: TicketDetail })).body;
  const env = after.envelopes.find(e => e.kind === 'SUPPLIER');
  assert.deepEqual(env.participants, before.participants);
  assert.equal(env.messages.at(-1).body, 'Upgrade confirmed for tonight.');
  assert.match(after.timeline.at(-1).message, /^Supplier reply from reservations@jumeirah-dubai\.ae/);
  // The requester never sees supplier threads.
  const lon = (await h.call('lon', 'GET', '/api/tickets/90213', { status: 200 })).body;
  assert.equal((lon.envelopes ?? []).length, 0);
});

test('a link stops working once the recipient is unpinned or it expires', async () => {
  const [cc] = (await issue()).links;
  const p = await h.prisma.envelopeParticipant.findFirst({ where: { envelopeId: supplierEnvelope.id, email: 'contracts@hotelbeds.com' } });
  await h.prisma.envelopeParticipant.update({ where: { id: p.id }, data: { isPinned: false } });
  try {
    assert.equal((await h.app.inject({ method: 'GET', url: `/api/supplier/threads/${cc.token}` })).statusCode, 404);
  } finally {
    await h.prisma.envelopeParticipant.update({ where: { id: p.id }, data: { isPinned: true } });
  }
  assert.equal((await h.app.inject({ method: 'GET', url: `/api/supplier/threads/${cc.token}` })).statusCode, 200);

  // Same secret, clock moved past the expiry: the token is refused.
  const keyed = { jwtSecret: randomBytes(32).toString('hex') };
  const late = await buildApp({ prisma: h.prisma, clock: makeClock(new Date(Date.parse(FIXTURE.now) + 8 * 86_400_000).toISOString()), ...keyed,
    supplierLinks: { repliesEnabled: true } });
  try {
    const token = supplierLinkSigner(keyed.jwtSecret).sign({ participantId: p.id, envelopeId: supplierEnvelope.id, expiresAt: new Date(Date.parse(FIXTURE.now) + 7 * 86_400_000) });
    assert.equal((await late.inject({ method: 'GET', url: `/api/supplier/threads/${token}` })).statusCode, 404);
  } finally { await late.close(); }
});

test('with replies turned off, the thread is read-only', async () => {
  const keyed = { jwtSecret: randomBytes(32).toString('hex') };
  const ro = await buildApp({ prisma: h.prisma, clock: makeClock(FIXTURE.now), ...keyed });
  try {
    const p = await h.prisma.envelopeParticipant.findFirst({ where: { envelopeId: supplierEnvelope.id, email: 'reservations@jumeirah-dubai.ae' } });
    const token = supplierLinkSigner(keyed.jwtSecret).sign({ participantId: p.id, envelopeId: supplierEnvelope.id, expiresAt: new Date(Date.parse(FIXTURE.now) + 86_400_000) });
    const get = await ro.inject({ method: 'GET', url: `/api/supplier/threads/${token}` });
    assert.equal(get.statusCode, 200);
    assert.equal(get.json().canReply, false);
    const post = await ro.inject({ method: 'POST', url: `/api/supplier/threads/${token}/messages`, payload: { body: 'hello' } });
    assert.equal(post.statusCode, 403);
  } finally { await ro.close(); }
});
