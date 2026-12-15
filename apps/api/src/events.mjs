// Near-realtime updates over Server-Sent Events (deck: "live queue, polling as fallback").
// The bus is in-process: one API instance pushes to the browsers connected to it. Events carry only
// what a client needs to decide whether to refetch (ids, version, status, queue, band), never ticket
// text, and each viewer only receives events inside their organization (and their agency, for a
// requester). Clients refetch through the normal routes, so access rules stay in one place.
// Scaling note: with several API instances, publish through Postgres LISTEN/NOTIFY instead of the
// local emitter; the stream format stays the same.
import { EventEmitter } from 'node:events';

const HEARTBEAT_MS = 25_000;

export function createEventBus() {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);
  let seq = 0;
  return {
    publish(event) {
      const full = { id: ++seq, at: new Date().toISOString(), ...event };
      emitter.emit('event', full);
      return full;
    },
    subscribe(listener) {
      emitter.on('event', listener);
      return () => emitter.off('event', listener);
    },
    get listeners() { return emitter.listenerCount('event'); },
  };
}

/** Who may see an event: same organization, and for a requester the same agency. Refresh events go to the whole org. */
export function visibleTo(user, event) {
  if (event.organizationId && event.organizationId !== user.organizationId) return false;
  if (event.type === 'ticket.changed' && user.role === 'REQUESTER' && event.agencyId !== user.agencyId) return false;
  return true;
}

const frame = event => {
  const { organizationId, ...body } = event; // the tenant id stays server-side
  return `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(body)}\n\n`;
};

/** Takes over the raw response and streams events for this user until the client or the server goes away. */
export function streamEvents({ bus, user, req, reply, origin, onOpen }) {
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform', // no-transform: proxies must not compress or buffer the stream
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // stop proxies such as nginx from buffering the stream
    'X-Request-Id': req.id,
    ...(origin && { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' }),
  });
  res.write(`retry: 5000\n: connected\n\n`);
  const unsubscribe = bus.subscribe(event => { if (visibleTo(user, event)) res.write(frame(event)); });
  const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
  heartbeat.unref();
  const close = () => { clearInterval(heartbeat); unsubscribe(); if (!res.writableEnded) res.end(); };
  req.raw.on('close', close);
  onOpen?.(close);
  return close;
}
