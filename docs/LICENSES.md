# Dependency licences and commercial use

Audit run on 15 Dec 2026 over the installed dependency trees of `apps/api`, `apps/web`,
`packages/engines`, `packages/shared` and `rules`: 175 npm packages, plus the Python and model
dependencies listed below. The npm data comes from each installed package's `package.json`. This is an
engineering check, not legal advice.

## Verdict

**Nothing found blocks selling ChronoCase commercially.** No AGPL, SSPL, BUSL, Elastic, Commons Clause or
non-commercial licences are present. Three items carry obligations, and one decision is open.

| Licence | Packages | What to do |
|---|---|---|
| MIT | 132 | Keep notices |
| Apache-2.0 | 15 (includes Prisma) | Keep notices and any NOTICE file |
| BSD-3-Clause / BSD-2-Clause / ISC / 0BSD / BlueOak-1.0.0 | 22 | Keep notices |
| MIT OR CC0-1.0 | 1 | Nothing |
| **LGPL-3.0-or-later** | `@img/sharp-libvips-*` (pulled in by Next.js image optimisation through `sharp`) | Fine when dynamically linked as shipped. Keep the licence notice and allow users to swap the library. To drop it, set `images: { unoptimized: true }` in `next.config` and remove `sharp`. |
| **CC-BY-4.0** | `caniuse-lite` (browser data used at build time) | Attribution only |
| UNKNOWN | `@chronocase/engines`, `@chronocase/shared` (ours) | No `license` field yet: see the open decision below |

## Key components

| Component | Licence | Notes |
|---|---|---|
| Next.js 16, React 19 | MIT | |
| Fastify 5, jose, pg, pg-copy-streams, zod | MIT | |
| Prisma 6 (client and CLI) | Apache-2.0 | |
| GoRules ZEN engine (`@gorules/zen-engine` 0.47) | MIT | The open-source engine only. GoRules' hosted editor/BRMS is a separate commercial product, and we don't use it. |
| FastEmbed (`fastembed` 3.0 npm) | MIT | Downloads the model at runtime |
| ONNX Runtime (`onnxruntime-node` 1.21) | MIT | |
| Embedding model `Qdrant/bge-small-en-v1.5-onnx-Q` | MIT | A quantised ONNX port of `BAAI/bge-small-en-v1.5`, which is also MIT, as the [model card](https://huggingface.co/Qdrant/bge-small-en-v1.5-onnx-Q) states. Not bundled in the repo; fetched into the local cache on first run. |
| DuckDB (Python 2.0.1, archive job) | MIT | |
| PostgreSQL 16 (run as a service, not bundled) | PostgreSQL Licence (permissive) | |
| Playwright (tests only) | Apache-2.0 | Not shipped to customers |

## Open decision for the owner

The repository has no `LICENSE` file, and our own packages don't declare one. Without a licence, the
code is "all rights reserved" by default. Before selling or open-sourcing it, the owner should choose
one of the following:

- **Proprietary:** add a `LICENSE` stating all rights reserved, and set `"license": "UNLICENSED"` in
  each `package.json`.
- **Open-core:** an open licence for parts of the code, with paid hosting and features on top.

This choice is the owner's, so nothing has been added yet. Separately, ship a third-party notices file
built from this audit with any release.

## How to rerun

```bash
node docs/tools/licence-audit.mjs apps/api apps/web packages/engines packages/shared rules
```
