# Running ChronoCase with Docker Compose

One command brings up PostgreSQL 16 (`db`), the Fastify + Prisma API (`api`) and the Next.js web workbench (`web`),
with the demo data seeded on first boot. Run it from a checkout that has both `apps/api` and `apps/web`
(the integration branch).

## Prerequisites

- Docker Engine and Docker Compose v2 (`docker compose`)
- `openssl` (or another generator for a 32+ character `JWT_SECRET`)

## Quick start

```sh
cp .env.example .env
# Edit .env: set POSTGRES_PASSWORD and JWT_SECRET (e.g. openssl rand -hex 32)
docker compose up --build
```

On first boot, `api` pushes the Prisma schema to `db` and seeds the demo organization and tickets automatically (only when the database has no `Organization` rows).

## URLs

- Web workbench: http://localhost:3000
- API base URL: http://localhost:4000
- API readiness / health: http://127.0.0.1:4000/api/ready and http://127.0.0.1:4000/api/health
- Engines / embedder status: http://127.0.0.1:4000/api/engines/health

Ports `3000`, `4000` and the database's `5432` are published on `127.0.0.1` only. `web` runs with `network_mode: "service:api"` so Next.js's loopback API rewrite (`CHRONOCASE_API_ORIGIN=http://127.0.0.1:4000`) reaches `api` directly.

## Demo accounts

Demo login uses email only (no passwords). See [docs/API.md#demo-accounts](API.md#demo-accounts) for the full list of requester, agent, escalation manager, and lead emails.

## Resetting data

To wipe the PostgreSQL volume and re-seed from scratch on the next `up`:

```sh
docker compose down -v
```

## Demo simulation drawer

`docker-compose.yml` sets `CHRONOCASE_SIM=1`, so the drawer can move the frozen demo clock and add desk outages, and a Lead (Vikram) can reset the demo data. For any deployment that holds real data, set `CHRONOCASE_SIM=0` in `.env`: the drawer then shows read-only and every write answers 403.

## Optional: 55K bulk seed and FastEmbed

- **55,000 synthetic tickets:** set `SEED_BULK=1` in `.env` before the first boot (or after `docker compose down -v`). `packages/engines/scripts/seed-55k.mjs` only runs when the database was empty.
- **FastEmbed (`BAAI/bge-small-en-v1.5`):** by default `docker-compose.yml` sets `CHRONOCASE_EMBEDDER=hash` so the container starts offline without downloading an ONNX model. Remove `CHRONOCASE_EMBEDDER` from `docker-compose.yml` (or set `CHRONOCASE_EMBEDDER=` in `.env`) to enable FastEmbed.

## Troubleshooting

- **Port already in use:** for `5432` (a local PostgreSQL), set `DB_PORT=5433` in `.env`; for `3000` or `4000`, stop the
  local dev server using it, or change the host side of the two port mappings on `api` in `docker-compose.yml`.
- **`JWT_SECRET` missing or rejected:** Compose fails immediately with `set JWT_SECRET in .env` if `JWT_SECRET` is unset or empty, and the API requires at least 32 characters. Generate one with `openssl rand -hex 32` and add it to `.env`.
- **Stopping:** `docker compose down` stops everything and keeps the data; the API finishes in-flight
  requests and exits cleanly on SIGTERM.
- **Logs:** `docker compose logs -f api` prints one JSON line per request with its request id.
- **API exits at start after an update that changed the database schema:** the startup step applies the
  schema without dropping data, so a change it can't make safely stops the API. Before the first release
  there is no data worth keeping: run `docker compose down -v` and `docker compose up --build` to start fresh.
- **Another tenant:** `docker compose exec api npm run tenant:apply -- seed-data/<file>.json` (the file must
  be in the image; see `docs/API.md`, "Tenant configuration").
