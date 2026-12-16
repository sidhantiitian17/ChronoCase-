// Text embeddings for linking, intent prototypes and theme centroids.
//
// Primary backend: FastEmbed BAAI/bge-small-en-v1.5 (ONNX, CPU, in-process), as the G14 deck says.
// Fallback backend: a deterministic hashed word + character n-gram vector. It is used when the ONNX
// model is not on disk yet (it downloads in the background), cannot be fetched, or CHRONOCASE_EMBEDDER=hash. Each backend carries
// its own similarity bands, because cosine scales differ between models. The active backend is
// reported by /api/engines/health so the demo never claims FastEmbed when it is not running.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { LINK_AUTO_MIN, LINK_SUGGEST_MIN } from '@chronocase/shared';

/** Cosine similarity of two L2-normalised vectors. */
export function cosine(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

export function normalize(vec) {
  let norm = 0;
  for (let i = 0; i < vec.length; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm) || 1;
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] / norm;
  return out;
}

/** Mean of vectors, re-normalised (a centroid). */
export function centroid(vectors) {
  if (!vectors.length) return null;
  const sum = new Float32Array(vectors[0].length);
  for (const v of vectors) for (let i = 0; i < v.length; i++) sum[i] += v[i];
  return normalize(sum);
}

const STOP = new Set(('a an the and or but if of to in on at by for with from as is are was were be been being '
  + 'this that these those it its i we you he she they me us our your my their them please kindly hi hello dear '
  + 'regards thanks thank team can could would should will shall do does did have has had not no yes any all '
  + 'there here what when where which who how also just still again').split(' '));

/** Lower-case word tokens with booking references collapsed to one token. Shared by the hash embedder and c-TF-IDF. */
export function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/tboh[\s_-]*[0-9oil|]{4,9}/g, ' tbohref ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(t => t.length > 1 && !STOP.has(t) && !/^\d+$/.test(t));
}

function bucket(feature, dim) {
  const h = createHash('md5').update(feature).digest();
  return { index: h.readUInt32LE(0) % dim, sign: h[4] & 1 ? 1 : -1 };
}

/** Deterministic fallback embedder: hashed unigrams, bigrams and char 4-grams with sublinear weights. */
export function createHashEmbedder({ dim = 768 } = {}) {
  const embedOne = text => {
    const v = new Float32Array(dim);
    const tokens = tokenize(text);
    const add = (feature, weight) => { const { index, sign } = bucket(feature, dim); v[index] += sign * weight; };
    tokens.forEach((t, i) => {
      add(`w:${t}`, 1.0);
      if (i > 0) add(`b:${tokens[i - 1]}_${t}`, 0.7);
      const padded = `#${t}#`;
      for (let j = 0; j + 4 <= padded.length; j++) add(`c:${padded.slice(j, j + 4)}`, 0.35);
    });
    return normalize(v);
  };
  return {
    name: 'hash-ngram',
    model: 'hashed word+char n-grams (fallback)',
    dim,
    // Calibrated on src/fixtures/link-pairs.mjs: same-request pairs that share wording score 0.6+, unrelated
    // requests stay under 0.2. Paraphrases with few shared words are missed: that is FastEmbed's job.
    bands: { auto: 0.6, suggest: 0.3 },
    async embed(texts) { return texts.map(embedOne); },
  };
}

export const FASTEMBED_REPO = 'Qdrant/bge-small-en-v1.5-onnx-Q';
export const fastembedCacheDir = () => process.env.FASTEMBED_CACHE_DIR || `${process.env.HOME || '.'}/.cache/fastembed`;

/** True when the bge-small ONNX files are already on disk, so loading needs no network. */
export function fastembedModelCached(cacheDir = fastembedCacheDir()) {
  const dir = join(cacheDir, FASTEMBED_REPO.replace('/', '_'));
  return ['model_optimized.onnx', 'tokenizer.json', 'tokenizer_config.json', 'config.json', 'special_tokens_map.json'].every(f => existsSync(join(dir, f)));
}

/** FastEmbed bge-small. Resolves to null when the model cannot be loaded (timeoutMs 0 waits as long as it takes). */
export async function createFastEmbedder({ cacheDir, timeoutMs = 60_000, showDownloadProgress = false } = {}) {
  try {
    const { EmbeddingModel, FlagEmbedding } = await import('fastembed');
    // FastEmbed pads every input to maxLength. Short support contacts do not need 512 padded tokens.
    const init = FlagEmbedding.init({ model: EmbeddingModel.BGESmallENV15, maxLength: 96,
      cacheDir: cacheDir || fastembedCacheDir(), showDownloadProgress });
    const model = timeoutMs > 0
      ? await Promise.race([init, new Promise((_, reject) => setTimeout(() => reject(new Error('fastembed init timeout')), timeoutMs).unref())])
      : await init;
    const embedder = {
      name: 'fastembed',
      model: 'BAAI/bge-small-en-v1.5 (ONNX)',
      dim: 384,
      bands: { auto: LINK_AUTO_MIN, suggest: LINK_SUGGEST_MIN },
      embed: cacheEmbeddings(async texts => {
        const out = [];
        for await (const batch of model.embed(texts, 16)) {
          for (const vec of batch) out.push(normalize(vec));
          // Yield between inference batches so active HTTP requests can make progress.
          await new Promise(resolve => setImmediate(resolve));
        }
        return out;
      }),
    };
    await embedder.embed(['warm up']); // fails here, not mid-request, if the model files are broken
    return embedder;
  } catch (err) {
    createFastEmbedder.lastError = err?.cause?.message || err?.message || String(err);
    return null;
  }
}

// One bounded cache per loaded model. Exact input keys preserve every ticket's
// weight in analytics and automatically miss when a title or description changes.
export function cacheEmbeddings(compute, max = 8192) {
  const entries = new Map();
  let pending = Promise.resolve();
  return texts => {
    // Serialize native runs to avoid multiplying ONNX CPU and memory use.
    const run = pending.then(async () => {
      const found = new Map();
      const misses = [];
      for (const key of new Set(texts)) {
        if (entries.has(key)) {
          const value = entries.get(key);
          entries.delete(key);
          entries.set(key, value);
          found.set(key, value);
        } else misses.push(key);
      }
      if (misses.length) {
        const vectors = await compute(misses);
        misses.forEach((key, i) => {
          found.set(key, vectors[i]);
          entries.set(key, vectors[i]);
          if (entries.size > max) entries.delete(entries.keys().next().value);
        });
      }
      return texts.map(key => found.get(key));
    });
    pending = run.catch(() => {});
    return run;
  };
}

let shared;
const status = { state: 'idle', since: null };
const fallback = reason => Object.assign(createHashEmbedder(), { fallbackReason: reason });

/** Serve hash immediately with either a cached or a missing model, then promote atomically. */
export function getEmbedder({ prepare } = {}) {
  if (shared) return shared;
  if (process.env.CHRONOCASE_EMBEDDER === 'hash') {
    Object.assign(status, { state: 'forced', since: new Date().toISOString() });
    return (shared = Promise.resolve(fallback('forced by CHRONOCASE_EMBEDDER=hash')));
  }
  const state = fastembedModelCached() ? 'loading' : 'downloading';
  const interim = fallback(`FastEmbed model is ${state}; using the hashed n-gram fallback until it is ready`);
  const initial = shared = Promise.resolve(interim);
  Object.assign(status, { state, since: new Date().toISOString() });
  createFastEmbedder({ timeoutMs: 0 }).then(async fast => {
    if (shared !== initial) return;
    if (fast && prepare) {
      const loading = Promise.resolve(fallback('FastEmbed is warming recent ticket vectors; using the hashed n-gram fallback until it is ready'));
      shared = loading;
      Object.assign(status, { state: 'loading', since: new Date().toISOString() });
      try { await prepare(fast); } catch (error) {
        if (shared !== loading) return;
        Object.assign(status, { state: 'failed', since: new Date().toISOString() });
        shared = Promise.resolve(fallback('FastEmbed could not warm recent ticket vectors; using the hashed n-gram fallback'));
        return;
      }
      if (shared !== loading) return;
    }
    Object.assign(status, { state: fast ? 'ready' : 'failed', since: new Date().toISOString() });
    shared = Promise.resolve(fast || fallback(`FastEmbed model unavailable: ${createFastEmbedder.lastError}`));
  });
  return initial;
}

/** Where the semantic model stands: forced | loading | downloading | ready | failed. */
export function embedderStatus() { return { ...status }; }

/** Test hook: replace the process-wide embedder. */
export function setEmbedder(embedder) { shared = Promise.resolve(embedder); Object.assign(status, { state: 'test', since: null }); }
