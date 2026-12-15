// Fixed-window rate limiter kept in memory, used on sign-in. One API instance only; behind several
// instances, put the same limit in the load balancer or move the counters to Redis.
export function createRateLimiter({ limit, windowMs, now = () => Date.now() }) {
  const hits = new Map();
  return {
    /** Counts one attempt for key. Returns { ok, retryAfterSeconds }. */
    hit(key) {
      const t = now();
      let entry = hits.get(key);
      if (!entry || t >= entry.resetAt) {
        entry = { count: 0, resetAt: t + windowMs };
        hits.set(key, entry);
      }
      entry.count += 1;
      if (hits.size > 10_000) for (const [k, e] of hits) if (t >= e.resetAt) hits.delete(k);
      return { ok: entry.count <= limit, retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - t) / 1000)) };
    },
  };
}
