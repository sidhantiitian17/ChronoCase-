// How the embedder is chosen when FastEmbed's model is not on disk. Runs in its own process
// (node --test isolates files), with the model host pointed at a closed local port so no network is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cache = mkdtempSync(join(tmpdir(), 'fastembed-'));
delete process.env.CHRONOCASE_EMBEDDER;
process.env.FASTEMBED_CACHE_DIR = cache;
process.env.HF_ENDPOINT = 'http://127.0.0.1:9';
const { getEmbedder, embedderStatus, fastembedModelCached } = await import('./embedder.mjs');

test('a missing model never blocks a request: the labelled fallback answers while it downloads', async () => {
  assert.equal(fastembedModelCached(cache), false);
  const t0 = Date.now();
  const first = await getEmbedder();
  assert.ok(Date.now() - t0 < 500, 'returned without waiting for the download');
  assert.equal(first.name, 'hash-ngram');
  assert.match(first.fallbackReason, /downloading/);
  assert.equal(embedderStatus().state, 'downloading');
  assert.equal(await getEmbedder(), first, 'same embedder for every request meanwhile');
});

test('a failed download keeps the fallback and says why', async () => {
  for (let i = 0; i < 100 && embedderStatus().state === 'downloading'; i++) await new Promise(r => setTimeout(r, 50));
  assert.equal(embedderStatus().state, 'failed');
  const e = await getEmbedder();
  assert.equal(e.name, 'hash-ngram');
  assert.match(e.fallbackReason, /FastEmbed model unavailable/);
  rmSync(cache, { recursive: true, force: true });
});

test('a cached model also serves hash without waiting for load or warm-up', async () => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { getEmbedder, embedderStatus, FASTEMBED_REPO } = await import('./embedder.mjs?cached-model-regression');
  const dir = join(cache, FASTEMBED_REPO.replace('/', '_'));
  mkdirSync(dir, { recursive: true });
  for (const file of ['model_optimized.onnx', 'tokenizer.json', 'tokenizer_config.json', 'config.json', 'special_tokens_map.json']) {
    writeFileSync(join(dir, file), '{}');
  }
  try {
    const selecting = getEmbedder();
    assert.equal(embedderStatus().state, 'loading');
    const first = await selecting;
    assert.equal(first.name, 'hash-ngram');
    assert.match(first.fallbackReason, /loading/);
    for (let i = 0; i < 100 && embedderStatus().state === 'loading'; i++) await new Promise(r => setTimeout(r, 50));
    assert.equal(embedderStatus().state, 'failed');
    assert.equal((await getEmbedder()).name, 'hash-ngram');
  } finally { rmSync(cache, { recursive: true, force: true }); }
});
