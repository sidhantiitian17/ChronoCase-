import test from 'node:test';
import assert from 'node:assert/strict';
import { VersionedCache } from './cache.mjs';

test('reuses a result while the version is unchanged and rebuilds when it changes', async () => {
  const cache = new VersionedCache();
  let builds = 0;
  const build = async () => ++builds;
  assert.equal(await cache.get('org|w', 'v1', build), 1);
  assert.equal(await cache.get('org|w', 'v1', build), 1);
  assert.equal(await cache.get('org|w', 'v2', build), 2);
  assert.equal(await cache.get('other|w', 'v2', build), 3);
  assert.deepEqual([cache.hits, cache.misses], [1, 3]);
});

test('concurrent callers share one build', async () => {
  const cache = new VersionedCache();
  let builds = 0;
  const build = () => new Promise(r => setTimeout(() => r(++builds), 10));
  const all = await Promise.all([1, 2, 3].map(() => cache.get('k', 'v', build)));
  assert.deepEqual(all, [1, 1, 1]);
  assert.equal(builds, 1);
});

test('drops a failed build, expires old entries and keeps at most max keys', async () => {
  let t = 0;
  const cache = new VersionedCache({ max: 2, ttlMs: 100, now: () => t });
  await assert.rejects(cache.get('k', 'v', async () => { throw new Error('boom'); }), /boom/);
  await new Promise(r => setImmediate(r));
  assert.equal(await cache.get('k', 'v', async () => 'ok'), 'ok');
  t = 150;
  assert.equal(await cache.get('k', 'v', async () => 'fresh'), 'fresh');
  await cache.get('a', 'v', async () => 1);
  await cache.get('b', 'v', async () => 2);
  assert.equal(cache.entries.size, 2);
  assert.equal(cache.entries.has('k'), false);
});
