// Test harness: a seeded disposable database and an in-process app with the fixture clock.
process.env.CHRONOCASE_EMBEDDER ??= 'hash'; // offline, deterministic embedder for tests
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { FIXTURE, ErrorBody } from '@chronocase/shared';
import { buildApp } from '../src/app.mjs';
import { makeClock } from '../src/clock.mjs';
import { seed } from '../src/seed.mjs';

if (!/test/i.test(process.env.DATABASE_URL ?? '')) {
  throw new Error('Tests wipe the database: point DATABASE_URL at a database whose name contains "test"');
}

export async function setup() {
  const prisma = new PrismaClient();
  await seed(prisma);
  const app = await buildApp({ prisma, clock: makeClock(FIXTURE.now), jwtSecret: randomBytes(32).toString('hex'), simulation: true, supplierLinks: { repliesEnabled: true }, // fresh per run, never stored
    webhooks: { allowPrivate: true, retryMs: 5, timeoutMs: 2000 } }); // tests receive webhooks on 127.0.0.1
  const tokens = {};
  async function login(who) {
    if (!tokens[who]) {
      const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: FIXTURE.users[who] ?? who } });
      assert.equal(res.statusCode, 200, res.body);
      tokens[who] = res.json().token;
    }
    return tokens[who];
  }
  /** Calls the API as a demo user; checks the body against a shared schema on success, ErrorBody otherwise. */
  async function call(who, method, url, { body, schema, status } = {}) {
    const headers = who ? { authorization: `Bearer ${await login(who)}` } : {};
    const res = await app.inject({ method, url, headers, ...(body !== undefined && { payload: body }) });
    const json = res.body ? res.json() : null;
    if (status != null) assert.equal(res.statusCode, status, `${method} ${url}: ${res.body}`);
    if (res.statusCode < 300 && schema) schema.parse(json);
    if (res.statusCode >= 400) ErrorBody.parse(json);
    return { status: res.statusCode, body: json };
  }
  return { prisma, app, call, close: async () => { await app.close(); await prisma.$disconnect(); } };
}
