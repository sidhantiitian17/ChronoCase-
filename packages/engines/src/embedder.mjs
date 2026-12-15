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
  return ['model_optimized.onnx', 'tokenizer.json', 'config.json'].every(f => existsSync(join(dir, f)));
}

/** FastEmbed bge-small. Resolves to null when the model cannot be loaded (timeoutMs 0 waits as long as it takes). */
export async function createFastEmbedder({ cacheDir, timeoutMs = 60_000, showDownloadProgress = false } = {}) {
  try {
    const { EmbeddingModel, FlagEmbedding } = await import('fastembed');
    const init = FlagEmbedding.init({ model: EmbeddingModel.BGESmallENV15, cacheDir: cacheDir || fastembedCacheDir(), showDownloadProgress });
    const model = timeoutMs > 0
      ? await Promise.race([init, new Promise((_, reject) => setTimeout(() => reject(new Error('fastembed init timeout')), timeoutMs).unref())])
      : await init;
    const embedder = {
      name: 'fastembed',
      model: 'BAAI/bge-small-en-v1.5 (ONNX)',
      dim: 384,
      bands: { auto: LINK_AUTO_MIN, suggest: LINK_SUGGEST_MIN },
      async embed(texts) {
        const out = [];
        for await (const batch of model.embed(texts, 64)) for (const vec of batch) out.push(normalize(vec));
        return out;
      },
    };
    await embedder.embed(['warm up']); // fails here, not mid-request, if the model files are broken
    return embedder;
  } catch (err) {
    createFastEmbedder.lastError = err?.cause?.message || err?.message || String(err);
    return null;
  }
}

let shared;
const status = { state: 'idle', since: null };
const fallback = reason => Object.assign(createHashEmbedder(), { fallbackReason: reason });

/**
 * The process-wide embedder, chosen without blocking a request on a download:
 *  - CHRONOCASE_EMBEDDER=hash forces the labelled fallback (tests, offline demos).
 *  - Model already on disk: FastEmbed loads straight away.
 *  - Model missing: the labelled fallback answers at once while FastEmbed downloads in the
 *    background (from HF_ENDPOINT, default huggingface.co); requests switch to FastEmbed as soon as
 *    it is ready. `npm run model:download` fetches it ahead of time.
 * Each request awaits one embedder and uses it for both sides of a comparison, so the switch is safe.
 */
export function getEmbedder() {
  if (shared) return shared;
  if (process.env.CHRONOCASE_EMBEDDER === 'hash') {
    Object.assign(status, { state: 'forced', since: new Date().toISOString() });
    return (shared = Promise.resolve(fallback('forced by CHRONOCASE_EMBEDDER=hash')));
  }
  if (fastembedModelCached()) {
    Object.assign(status, { state: 'loading', since: new Date().toISOString() });
    return (shared = (async () => {
      const fast = await createFastEmbedder();
      Object.assign(status, { state: fast ? 'ready' : 'failed', since: new Date().toISOString() });
      return fast || fallback(`FastEmbed model failed to load: ${createFastEmbedder.lastError}`);
    })());
  }
  const interim = fallback('FastEmbed model is downloading; using the hashed n-gram fallback until it is ready');
  shared = Promise.resolve(interim);
  Object.assign(status, { state: 'downloading', since: new Date().toISOString() });
  createFastEmbedder({ timeoutMs: 0 }).then(fast => {
    if (status.state !== 'downloading') return; // replaced meanwhile (test hook)
    Object.assign(status, { state: fast ? 'ready' : 'failed', since: new Date().toISOString() });
    if (fast) shared = Promise.resolve(fast);
    else interim.fallbackReason = `FastEmbed model unavailable: ${createFastEmbedder.lastError}`;
  });
  return shared;
}

/** Where the semantic model stands: forced | loading | downloading | ready | failed. */
export function embedderStatus() { return { ...status }; }

/** Test hook: replace the process-wide embedder. */
export function setEmbedder(embedder) { shared = Promise.resolve(embedder); Object.assign(status, { state: 'test', since: null }); }
