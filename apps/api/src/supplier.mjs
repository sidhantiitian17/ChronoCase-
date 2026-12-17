// Supplier reply links (problem statement stretch goal: supplier portal thread UX).
//
// Staff issue one link per pinned supplier recipient of a SUPPLIER side conversation. The link carries
// a signed, expiring token naming that participant and that thread, so a supplier can read the thread
// and reply without an account or a session. The token reaches one thread only; every failure (bad
// signature, expired, participant removed, thread gone) is the same plain 404, so a probe learns nothing.
//
// A reply is stored like an inbound supplier email: an EnvelopeMessage from the participant's address,
// delivered to the thread's routing address, plus an ENVELOPE_MESSAGE timeline event and a live update.
// Pinned recipients are never changed here. Replies need SUPPLIER_PORTAL_REPLIES=1, so a shared public
// demo can show the thread read-only.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { EnvelopeMessageInput, SupplierReplyInput } from '@chronocase/shared';
import { badRequest, conflict, forbidden, notFound, tooManyRequests } from './errors.mjs';
import { createRateLimiter } from './ratelimit.mjs';
import { TICKET_INCLUDE, routingAddress } from './present.mjs';

const VERSION = 'v1';
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const b64 = buf => Buffer.from(buf).toString('base64url');

export function supplierLinkSigner(jwtSecret, { ttlHours = 168 } = {}) {
  // A key of its own, derived from the API secret, so a supplier token can never pass as a session token.
  const key = createHmac('sha256', jwtSecret).update('chronocase:supplier-link:v1').digest();
  const mac = data => createHmac('sha256', key).update(data).digest();
  return {
    ttlMs: ttlHours * 3600_000,
    sign({ participantId, envelopeId, expiresAt }) {
      const body = b64(JSON.stringify({ p: participantId, e: envelopeId, x: Math.floor(expiresAt.getTime() / 1000) }));
      return `${VERSION}.${body}.${b64(mac(`${VERSION}.${body}`))}`;
    },
    /** -> { participantId, envelopeId, expiresAt } or null. Never throws. */
    verify(token, now) {
      if (typeof token !== 'string' || token.length > 512) return null;
      const [v, body, sig] = token.split('.');
      if (v !== VERSION || !body || !sig) return null;
      const want = mac(`${VERSION}.${body}`);
      const got = Buffer.from(sig, 'base64url');
      if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
      let claims;
      try { claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
      if (!ID.test(String(claims?.p)) || !ID.test(String(claims?.e)) || !Number.isInteger(claims?.x)) return null;
      if (claims.x * 1000 <= now.getTime()) return null;
      return { participantId: claims.p, envelopeId: claims.e, expiresAt: new Date(claims.x * 1000) };
    },
  };
}

export function registerSupplierLinks(app, { prisma, clock, jwtSecret, currentUser, visibleTicket, event, require, parse, publish,
  repliesEnabled = false, ttlHours = 168 }) {
  const signer = supplierLinkSigner(jwtSecret, { ttlHours });
  const replyLimiter = createRateLimiter({ limit: 20, windowMs: 60_000 });
  const gone = () => notFound('This link is not valid or has expired');
  const noStore = reply => reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');

  // Staff: one link per pinned recipient of a supplier thread the caller can see.
  app.post('/api/envelopes/:envelopeId/supplier-links', async (req, reply) => {
    const user = await currentUser(req);
    require(user, 'envelope:write');
    const envelopeId = String(req.params.envelopeId);
    if (!ID.test(envelopeId)) throw notFound('Side conversation not found');
    const envelope = await prisma.envelopeChannel.findFirst({ where: { id: envelopeId, ticket: { agency: { organizationId: user.organizationId } } },
      include: { participants: { orderBy: { email: 'asc' } } } });
    if (!envelope) throw notFound('Side conversation not found');
    await visibleTicket(prisma, user, envelope.ticketId, TICKET_INCLUDE); // agency scope: 404 outside it
    if (envelope.kind !== 'SUPPLIER') throw badRequest('Reply links are only for supplier side conversations');
    const expiresAt = new Date(clock().getTime() + signer.ttlMs);
    const links = envelope.participants.filter(p => p.isPinned).map(p => {
      const token = signer.sign({ participantId: p.id, envelopeId: envelope.id, expiresAt });
      return { email: p.email, role: p.role, token, path: `/supplier/${token}` };
    });
    noStore(reply);
    return { envelopeId: envelope.id, expiresAt: expiresAt.toISOString(), links };
  });

  async function resolve(token) {
    const claims = signer.verify(token, clock());
    if (!claims) throw gone();
    const participant = await prisma.envelopeParticipant.findFirst({
      where: { id: claims.participantId, envelopeId: claims.envelopeId, isPinned: true, envelope: { kind: 'SUPPLIER' } },
      include: { envelope: { include: {
        participants: { where: { isPinned: true }, orderBy: { email: 'asc' } },
        messages: { orderBy: { createdAt: 'asc' } },
        ticket: { select: { id: true, status: true, bookingCase: { select: { bookingRef: true } } } },
      } } },
    });
    if (!participant) throw gone();
    return { claims, participant, envelope: participant.envelope };
  }

  const view = ({ claims, participant, envelope }) => ({
    subject: envelope.subject,
    bookingRef: envelope.ticket.bookingCase.bookingRef,
    you: { email: participant.email, role: participant.role },
    replyTo: routingAddress(envelope.routingToken),
    recipients: envelope.participants.map(p => ({ email: p.email, role: p.role })),
    messages: envelope.messages.map(m => ({ id: m.id, from: m.fromEmail, body: m.body, at: m.createdAt.toISOString(),
      deliveredTo: m.deliveredToList, fromYou: m.fromEmail.toLowerCase() === participant.email.toLowerCase() })),
    expiresAt: claims.expiresAt.toISOString(),
    canReply: repliesEnabled && envelope.ticket.status !== 'CLOSED',
  });

  // Public (token only): read one thread.
  app.get('/api/supplier/threads/:token', async (req, reply) => {
    const found = await resolve(req.params.token);
    noStore(reply);
    return view(found);
  });

  // Public (token only): reply as that participant.
  app.post('/api/supplier/threads/:token/messages', async (req, reply) => {
    const found = await resolve(req.params.token);
    noStore(reply);
    if (!repliesEnabled) throw forbidden('Supplier replies are turned off on this deployment');
    if (found.envelope.ticket.status === 'CLOSED') throw conflict('This ticket is closed');
    const check = replyLimiter.hit(found.participant.id);
    if (!check.ok) { reply.header('Retry-After', String(check.retryAfterSeconds)); throw tooManyRequests(); }
    const { body } = parse(SupplierReplyInput, req.body);
    parse(EnvelopeMessageInput, { body }); // same limits as a staff reply
    const ticket = await prisma.ticket.findUnique({ where: { id: found.envelope.ticket.id }, include: TICKET_INCLUDE });
    const to = routingAddress(found.envelope.routingToken);
    await prisma.$transaction(async tx => {
      await tx.envelopeMessage.create({ data: { envelopeId: found.envelope.id, fromEmail: found.participant.email, body, deliveredToList: [to], createdAt: clock() } });
      await event(tx, ticket, { type: 'ENVELOPE_MESSAGE', message: `Supplier reply from ${found.participant.email} (reply link)` });
    });
    await publish(ticket.id, 'envelope-message').catch(err => req.log.warn({ err }, 'live event failed'));
    reply.code(201);
    return view(await resolve(req.params.token));
  });
}
