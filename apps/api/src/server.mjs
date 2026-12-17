import { getEmbedder, warmRecentThemeVectors } from '@chronocase/engines';
import { PrismaClient } from '@prisma/client';
import { buildApp } from './app.mjs';
import { makeClock } from './clock.mjs';

const env = process.env;
const judgeDemo = env.CHRONOCASE_JUDGE_DEMO === '1';
if (judgeDemo) env.CHRONOCASE_EMBEDDER = 'hash';
const prisma = new PrismaClient();
const clock = makeClock(env.CLOCK_NOW);
const app = await buildApp({
  prisma,
  clock,
  jwtSecret: process.env.JWT_SECRET, // required: buildApp refuses to start without it
  webOrigin: env.WEB_ORIGIN ?? 'http://localhost:3000', // comma separated list of browser origins
  hsts: env.HSTS === '1', // only when served over HTTPS
  trustProxy: env.TRUST_PROXY === '1', // only behind a reverse proxy you control
  judgeDemo,
  simulation: !judgeDemo && env.CHRONOCASE_SIM === '1', // demo Simulation drawer writes; off in production
  webhooks: { allowPrivate: env.WEBHOOK_ALLOW_PRIVATE === '1' }, // http and private hosts, for local receivers only
  // Supplier reply links: replies are off unless SUPPLIER_PORTAL_REPLIES=1 (keep them off on a shared public demo).
  supplierLinks: { repliesEnabled: env.SUPPLIER_PORTAL_REPLIES === '1',
    ttlHours: Math.min(720, Math.max(1, Number(env.SUPPLIER_LINK_TTL_HOURS ?? 168) || 168)) },
  loginLimit: { perIp: Number(env.LOGIN_LIMIT_PER_IP ?? 60), perEmail: Number(env.LOGIN_LIMIT_PER_EMAIL ?? 20), windowMs: 60_000 },
  // Structured JSON logs (pino) with the request id on every line. Tokens and the events ticket are never logged.
  logger: {
    level: env.LOG_LEVEL ?? 'info',
    redact: ['req.headers.authorization', 'req.headers.cookie'],
    serializers: {
      // Supplier reply-link tokens are bearer secrets: keep them out of the logs.
      req: req => ({ id: req.id, method: req.method, url: req.url.split('?')[0].replace(/(\/api\/supplier\/threads\/)[^/]+/, '$1[token]'), ip: req.ip }),
    },
  },
});

// Keep stored SLA bands current and auto-escalate breaches (deck: <= 0.5h BREACHED + auto-escalate).
const SWEEP_MS = Number(env.SLA_SWEEP_MS ?? 60_000);
let sweeping = null;
const runSweep = () => {
  if (sweeping) return sweeping; // never overlap two sweeps
  sweeping = app.sweep().catch(err => app.log.error({ err }, 'SLA sweep failed')).finally(() => { sweeping = null; });
  return sweeping;
};
await runSweep();
const timer = setInterval(runSweep, SWEEP_MS);
timer.unref();

await app.listen({ port: Number(env.PORT ?? 4000), host: env.HOST ?? '0.0.0.0' });
app.log.info({ clockFrozenAt: env.CLOCK_NOW || null }, 'ChronoCase API ready');
void getEmbedder({ prepare: async embedder => {
  const started = Date.now();
  try {
    const tickets = await warmRecentThemeVectors(prisma, clock(), embedder);
    app.log.info({ tickets, durationMs: Date.now() - started }, 'FastEmbed recent ticket vectors ready');
  } catch (err) {
    app.log.error({ err }, 'FastEmbed recent ticket warm-up failed');
    throw err;
  }
} }); // asynchronous; hash stays available through startup

// Graceful shutdown: stop taking work, let in-flight requests and the current sweep finish, close the
// live streams, disconnect from the database. A second signal or a 10 s stall exits at once.
let stopping = false;
async function shutdown(signal) {
  if (stopping) process.exit(1);
  stopping = true;
  app.log.info({ signal }, 'shutting down');
  const force = setTimeout(() => { app.log.error('shutdown took too long; exiting'); process.exit(1); }, 10_000);
  force.unref();
  clearInterval(timer);
  app.markShuttingDown();
  try {
    await sweeping;
    await app.close();
    await prisma.$disconnect();
    process.exit(0);
  } catch (err) {
    app.log.error({ err }, 'shutdown failed');
    process.exit(1);
  }
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
