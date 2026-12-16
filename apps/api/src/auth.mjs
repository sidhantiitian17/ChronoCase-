// Demo sign-in: jose HS256 tokens (deck). Login is by email only; there are no passwords in the demo.
import { SignJWT, jwtVerify } from 'jose';

const key = secret => new TextEncoder().encode(secret);

export async function signToken(user, secret) {
  return new SignJWT({ role: user.role, agencyId: user.agencyId ?? null })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime('12h')
    .sign(key(secret));
}

export async function verifyToken(token, secret) {
  const { payload } = await jwtVerify(token, key(secret), { algorithms: ['HS256'] });
  return payload;
}

/** A 60-second token that only opens the live-updates stream (EventSource cannot send an Authorization header). */
export const EVENTS_TICKET_SECONDS = 60;
export async function signEventsTicket(user, secret) {
  return new SignJWT({ purpose: 'events' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime(`${EVENTS_TICKET_SECONDS}s`)
    .sign(key(secret));
}
