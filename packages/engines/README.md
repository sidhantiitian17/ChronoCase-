# @chronocase/engines

Linking, two-level intent, insights and the data path for ChronoCase. The package is plain ESM with
no build step. The API mounts it with `registerEngines(app, { prisma, clock, jwtSecret })`, and the
route and field contract lives in `packages/shared/src/engines.mjs` (`ENGINE_API` and zod schemas).

| Module | What it does |
|---|---|
| `src/resolver.mjs` | Joins a new contact to its BookingCase. Exact TBOH match after OCR cleanup (O→0, I/l→1 on the digits), then semantic match within the same agency and 14 days (auto ≥ 0.82 and provisional, suggest ≥ 0.65). The same ref at another agency never links. |
| `src/intent.mjs` | Two-level intent (`FAMILY::SUBTYPE`). Weighted rules decide when they are clear, embedding prototypes otherwise, and a manual override stays with the agent. |
| `src/insights.mjs` | c-TF-IDF themes per intent with examples, week-over-week trend and a suggested bug link, plus the 3-bullet linked-history digest. |
| `src/export.mjs` | Uncapped CSV export through `COPY … TO STDOUT` and pg-copy-streams. |
| `scripts/seed-55k.mjs` | Adds 55,000 deterministic tickets for the demo (run after the API seed). |
| `scripts/archive_parquet.py` | Copies closed tickets older than 90 days to ZSTD Parquet with a manifest (needs `pip install duckdb`). |

See `docs/DATA-PATH.md` for the export, near-realtime and retention design.

## Similarity model

The primary model is FastEmbed `BAAI/bge-small-en-v1.5`, an ONNX model that runs on CPU inside the
API process with no API key. You don't need to do anything for it:

- **First run:** the model (a quantized ONNX file of a few tens of MB) downloads in the background from Hugging Face. Requests don't
  wait for it. Until it is ready they use a hashed word and character n-gram fallback, then switch over
  by themselves.
- **Later runs:** the model loads from `~/.cache/fastembed` (or `FASTEMBED_CACHE_DIR`) in the
  background, with the same non-blocking fallback until the warm-up completes.
- **CPU cost:** ticket embeddings use up to 96 tokens and small inference batches. Repeated identical
  input reuses its vector in a bounded, in-memory cache; edited text gets a new vector. Analytics
  still counts each ticket separately. Theme reports cached during warm-up do not carry over to
  FastEmbed once it is ready. At API boot, the recent report window is warmed in the background
  (up to 4,096 tickets) while hash mode remains usable. The model is reported ready once this is done.
- **Ahead of time:** `npm run model:download` in this folder fetches the model and checks it loads.
  `HF_ENDPOINT` points it at a mirror.
- **Offline or in tests:** `CHRONOCASE_EMBEDDER=hash` forces the fallback.

`GET /api/engines/health` always says which one is answering: `embedder.name` is `fastembed` or
`hash-ngram`, `embedder.state` is `ready`, `downloading`, `failed` or `forced`, and `fallbackReason`
explains a fallback. The fallback has its own similarity bands (auto 0.6, suggest 0.3) because its
cosine scale differs. It catches same-wording repeats but misses paraphrases with few shared words.

## Tests

```bash
npm install
npm test                                                     # unit tests, no database
DATABASE_URL=postgresql://<user>@localhost:5432/chronocase_test npm run test:api   # with the API, wipes that DB
```

`test:api` mounts the engines on the real `apps/api` app, so run `npx prisma db push` in `apps/api`
against the test database first.
