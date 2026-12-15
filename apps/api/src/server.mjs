import { PrismaClient } from '@prisma/client';
import { buildApp } from './app.mjs';
import { makeClock } from './clock.mjs';

const prisma = new PrismaClient();
const app = await buildApp({
  prisma,
  clock: makeClock(process.env.CLOCK_NOW),
  jwtSecret: process.env.JWT_SECRET ?? 'dev-only-secret',
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:3000',
});
await app.listen({ port: Number(process.env.PORT ?? 4000), host: '0.0.0.0' });
console.log(`ChronoCase API on :${process.env.PORT ?? 4000}${process.env.CLOCK_NOW ? ` (clock frozen at ${process.env.CLOCK_NOW})` : ''}`);
