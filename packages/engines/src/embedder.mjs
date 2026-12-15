// Text embeddings for linking, intent prototypes and theme centroids.
//
// Primary backend: FastEmbed BAAI/bge-small-en-v1.5 (ONNX, CPU, in-process), as the G14 deck says.
// Fallback backend: a deterministic hashed word + character n-gram vector. It is used when the ONNX
// model cannot be loaded (no network to fetch it, or CHRONOCASE_EMBEDDER=hash). Each backend carries
// its own similarity bands, because cosine scales differ between models. The active backend is
// reported by /api/engines/health so the demo never claims FastEmbed when it is not running.
import { createHash } from 'node:crypto';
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

/** FastEmbed bge-small. Resolves to null when the model cannot be loaded. */
export async function createFastEmbedder({ cacheDir, timeoutMs = 60_000 } = {}) {
  try {
    const { EmbeddingModel, FlagEmbedding } = await import('fastembed');
    const init = FlagEmbedding.init({
      model: EmbeddingModel.BGESmallENV15,
      cacheDir: cacheDir || process.env.FASTEMBED_CACHE_DIR || `${process.env.HOME || '.'}/.cache/fastembed`,
      showDownloadProgress: false,
    });
    const timer = new Promise((_, reject) => setTimeout(() => reject(new Error('fastembed init timeout')), timeoutMs).unref());
    const model = await Promise.race([init, timer]);
    return {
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
  } catch (err) {
    createFastEmbedder.lastError = err?.cause?.message || err?.message || String(err);
    return null;
  }
}

let shared;
/**
 * The process-wide embedder. CHRONOCASE_EMBEDDER=hash forces the fallback (tests, offline demos);
 * otherwise FastEmbed is tried first and the fallback is used if it cannot load.
 */
export function getEmbedder() {
  if (!shared) {
    shared = (async () => {
      if (process.env.CHRONOCASE_EMBEDDER !== 'hash') {
        const fast = await createFastEmbedder();
        if (fast) return fast;
      }
      const hash = createHashEmbedder();
      hash.fallbackReason = process.env.CHRONOCASE_EMBEDDER === 'hash'
        ? 'forced by CHRONOCASE_EMBEDDER=hash'
        : `FastEmbed model unavailable: ${createFastEmbedder.lastError}`;
      return hash;
    })();
  }
  return shared;
}

/** Test hook: replace the process-wide embedder. */
export function setEmbedder(embedder) { shared = Promise.resolve(embedder); }
