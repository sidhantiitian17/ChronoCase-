#!/usr/bin/env node
// One-time download of the FastEmbed bge-small ONNX model into FASTEMBED_CACHE_DIR
// (default ~/.cache/fastembed), so the API starts with semantic similarity straight away instead of
// fetching it in the background on first run. Uses HF_ENDPOINT when set (for a mirror).
//   npm run model:download --workspace packages/engines     or     node packages/engines/scripts/download-model.mjs
import { createFastEmbedder, fastembedCacheDir, fastembedModelCached, cosine } from '../src/embedder.mjs';

const dir = fastembedCacheDir();
console.log(fastembedModelCached(dir) ? `Model already in ${dir}; checking it loads…` : `Downloading BAAI/bge-small-en-v1.5 into ${dir}…`);
const fast = await createFastEmbedder({ timeoutMs: 0, showDownloadProgress: true });
if (!fast) {
  console.error(`FastEmbed could not load: ${createFastEmbedder.lastError}`);
  console.error('The API still runs, using the hashed n-gram fallback (reported by /api/engines/health).');
  process.exit(1);
}
const [a, b, c] = await fast.embed([
  'Refund not received for cancelled booking',
  'Customer still waiting for the money back after cancellation',
  'Hotel could not find the voucher at check-in',
]);
console.log(`FastEmbed ready. Paraphrase similarity ${cosine(a, b).toFixed(2)}, unrelated ${cosine(a, c).toFixed(2)}.`);
