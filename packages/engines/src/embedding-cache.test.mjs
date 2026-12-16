import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cacheEmbeddings } from './embedder.mjs';
import { resolveForCreate } from './plugin.mjs';

test('vectors are reused across concurrent callers and duplicate inputs retain their order', async () => {
  const batches = [];
  const embed = cacheEmbeddings(async input => {
    batches.push(input);
    return input.map(x => [x.length]);
  }, 2);
  const [a, b] = await Promise.all([embed(['same', 'one', 'same']), embed(['same'])]);
  assert.deepEqual(a, [[4], [3], [4]]);
  assert.deepEqual(b, [[4]]);
  assert.deepEqual(batches, [['same', 'one']]);
  await embed(['changed']);
  await embed(['one']);
  assert.deepEqual(batches, [['same', 'one'], ['changed'], ['one']]);
});

test('a valid explicit reference on create looks up only same-agency exact matches', async () => {
  const queries = [];
  const prisma = { ticket: { findMany: async q => { queries.push(q); return []; } } };
  const input = { agencyId: 'dxb', bookingRef: 'TBOH-774I9', title: 'New ticket', description: '', now: new Date() };
  assert.equal((await resolveForCreate(prisma, { ...input, suggestions: false })).linkType, 'NEW');
  assert.deepEqual(queries[0].where, { agencyId: 'dxb', bookingCase: { bookingRef: 'TBOH-77419' } });
  await resolveForCreate(prisma, input);
  assert.equal(queries[1].where.agencyId, 'dxb');
  assert.ok(queries[1].where.OR[0].createdAt.gte);
});

test('startup warms a bounded default report window with the same ticket text as Insights', async () => {
  const { warmRecentThemeVectors } = await import('./insights.mjs');
  const now = new Date('2026-12-17T08:00:29Z');
  let query, inputs;
  const prisma = { ticket: { findMany: async q => { query = q; return [{ title: 'A refund', description: 'Still waiting' }]; } } };
  const count = await warmRecentThemeVectors(prisma, now, { embed: async texts => { inputs = texts; } });
  assert.equal(count, 1);
  assert.equal(query.take, 4096);
  assert.equal(query.where.createdAt.lte.toISOString(), '2026-12-17T08:00:00.000Z');
  assert.equal(query.where.createdAt.gt.toISOString(), '2026-12-03T08:00:00.000Z');
  assert.deepEqual(inputs, ['A refund. Still waiting']);
});
