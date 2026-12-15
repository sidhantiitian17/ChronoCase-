# Running the full stack in Docker

> **Not verified.** These files were written in a sandbox without Docker, so no image has been built and `docker compose up` has not been run. The parts that could be checked without Docker were: the API entrypoint (seeds an empty database once, leaves a seeded one alone, then serves), the compose file parsing as YAML, and the same install, build and start commands passing in CI and in `scripts/setup.sh`. For the demo, use `./scripts/setup.sh`, which is tested.

## Start it

```bash
cp .env.example .env
# In .env set POSTGRES_PASSWORD to something random, and add:
#   JWT_SECRET=<output of: openssl rand -hex 32>
docker compose -f deploy/compose.full.yml --env-file .env up --build
```

Then open http://127.0.0.1:3101 and sign in with a demo account from the main README.

- Add `SEED_BULK=1` to `.env` before the first start to load the 55,000 synthetic tickets.
- The clock is frozen at the demo date unless you set `CLOCK_NOW=` (empty) in `.env`.
- Data lives in the `db-data` volume. `docker compose -f deploy/compose.full.yml down -v` deletes it, and the next start seeds again.

## How it fits together

| Service | Image | Notes |
|---|---|---|
| `db` | `postgres:16` | Password from your `.env`. Not published to the host. |
| `api` | `deploy/api.Dockerfile` | Runs `prisma db push`, seeds only an empty database, then starts the API on 4000. Publishes 4000 and 3101 on 127.0.0.1 only. |
| `web` | `deploy/web.Dockerfile` | Next.js on 3101. Shares the API container's network, because the web app only proxies `/api/*` to a loopback API origin. |

Both images run as the unprivileged `node` user. Secrets come only from your local `.env`; the `*.dockerignore` files keep `.env` files and `node_modules` out of the build.

The engines try to download the FastEmbed model on first use and fall back to the hashed n-gram embedder until it is there; the model is kept in the `fastembed-cache` volume. Add `CHRONOCASE_EMBEDDER=hash` to `.env` to stay offline.

This compose file sits beside the root `docker-compose.yml`, which only starts Postgres for local development with `scripts/setup.sh`.
