import { PrismaClient } from '@prisma/client';
import { buildApp } from './app.mjs';
import { makeClock } from './clock.mjs';

const prisma = new PrismaClient();
const app = await buildApp({
  prisma,
  clock: makeClock(process.env.CLOCK_NOW),
  jwtSecret: process.env.JWT_SECRET, // required: buildApp refuses to start without it
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:3000',
});
// Keep stored SLA bands current and auto-escalate breaches (deck: <= 0.5h BREACHED + auto-escalate).
const SWEEP_MS = Number(process.env.SLA_SWEEP_MS ?? 60_000);
const runSweep = () => app.sweep().catch(err => console.error('SLA sweep failed:', err.message));
await runSweep();
setInterval(runSweep, SWEEP_MS).unref();
await app.listen({ port: Number(process.env.PORT ?? 4000), host: '0.0.0.0' });
console.log(`ChronoCase API on :${process.env.PORT ?? 4000}${process.env.CLOCK_NOW ? ` (clock frozen at ${process.env.CLOCK_NOW})` : ''}`);
