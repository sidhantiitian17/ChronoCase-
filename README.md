# ChronoCase

A booking-aware support desk for TBO's operations team, built for the VoyageHack OpsDesk problem.
Every contact about a hotel booking lands on one booking case, so an agent sees the earlier contacts,
the travel deadline and the time left before it matters. Tickets are routed by rule, side
conversations with suppliers keep their recipients through transfers, and urgent cases escalate
before the cancellation deadline passes.

> [!WARNING]
> Synthetic demo only. Sign-in is passwordless and meant for loopback use. All agencies, bookings,
> tickets and email addresses are made up, and the app never sends real email.

Order of authority for every decision: the TBO OpsDesk problem statement first, then our selected
G14 deck, then the reference design PDF only where the deck is silent.

## What's in the repo

| Path | What it is |
|---|---|
| `packages/shared` | The contract both sides use: zod schemas, route table, status flow, role permissions, slack/SLA/Q-score rules, regional calendars, demo fixtures |
| `apps/api` | Fastify 5 + Prisma 6 + PostgreSQL 16 API |
| `rules/routing_jdm.json` | GoRules ZEN decision table for routing (rules R-100 and up) |
| `packages/engines` | Booking resolver and similarity linking, two-level intent suggestion, c-TF-IDF themes and digest, streamed CSV export, DuckDB Parquet archive, 55K-ticket seed. Mounted into the API |
| `apps/web` | Next.js workbench: live API mode and an offline fixture mode |
| `docker/`, `docker-compose.yml` | One-command setup: database, API and web with the demo seed |
| `docs/` | [Architecture](docs/ARCHITECTURE.md), [API and demo accounts](docs/API.md), [Docker](docs/DOCKER.md), [demo runbook and recording script](docs/frontend-demo-runbook.md) |
| repo root `*.mjs`, `public/` | The original Node + SQLite demo, kept as a fallback. See [docs/LEGACY-SQLITE.md](docs/LEGACY-SQLITE.md) |

## Run it

### One command (Docker)

```bash
cp .env.example .env      # set POSTGRES_PASSWORD and JWT_SECRET=$(openssl rand -hex 32)
docker compose up --build # web on http://localhost:3000, API on http://localhost:4000
```

The API pushes the schema and seeds the demo data on first boot; set `SEED_BULK=1` for the 55K
tickets as well. Details, reset and troubleshooting: [docs/DOCKER.md](docs/DOCKER.md).

### By hand

You need Node.js 22 or newer (CI uses 24), Docker (or any PostgreSQL 16), and `openssl`.
Python 3 with `duckdb` is only needed for the Parquet archive.

Nothing secret is committed. Each machine keeps its own values in gitignored `.env` files.

```bash
# 1. Database
cp .env.example .env                  # set POSTGRES_PASSWORD (and POSTGRES_USER if you like)
docker compose up -d db

# 2. Dependencies
(cd packages/shared && npm ci)
(cd packages/engines && npm ci)
(cd apps/api && npm ci)
(cd apps/web && npm ci)

# 3. API: schema, demo seed, optional 55K bulk seed, start
cd apps/api
cp .env.example .env                  # DATABASE_URL with the same user/password, JWT_SECRET=$(openssl rand -hex 32)
npm run generate && npm run db:push
npm run seed                          # curated demo data for journeys A to E
node --env-file=.env ../../packages/engines/scripts/seed-55k.mjs   # optional: 55,000 more tickets
npm start                             # http://127.0.0.1:4000, refuses to start without JWT_SECRET

# 4. Web, in a second terminal
cd apps/web
export CHRONOCASE_API_ORIGIN=http://127.0.0.1:4000   # needed at build time and run time
npm run build
npm start -- --hostname 127.0.0.1 --port 3101       # open http://127.0.0.1:3101 and pick Live API
```

`npm run seed` resets the demo data. Running it again before a recording gives a clean start.

### Demo clock and simulation

`CLOCK_NOW=2026-12-17T08:00:00.000Z` in `apps/api/.env` freezes the API clock, so the SLA numbers in
the journeys always come out the same (for example 180 minutes of slack on ticket 77419). While the
clock is frozen, staff can move it and simulate desk outages with `/api/sim/clock`,
`/api/sim/outages` and `/api/sim/reset`. Each change runs the SLA sweep, which also runs every minute.
Leave `CLOCK_NOW` empty to run on real time.

### Demo accounts

Sign in with an email only. The accounts for requesters (agencies DXB, LON, RUH), agents, the
Escalation Manager and the Lead are listed in [docs/API.md](docs/API.md#demo-accounts).

## Tests

```bash
(cd packages/shared && npm test)
# API tests wipe their database, so the name must contain "test"
(cd apps/api && DATABASE_URL=postgresql://<user>:<password>@localhost:5432/chronocase_test npm test)
(cd packages/engines && CHRONOCASE_EMBEDDER=hash node --test --test-concurrency=1 src/*.test.mjs test/*.test.mjs)
(cd apps/web && npm test)
```

Live journeys against a running, freshly seeded API and web app (they create and change records, so
use a disposable database):

```bash
cd apps/web
CHRONOCASE_DISPOSABLE_DB=1 CHRONOCASE_TEST_ENGINES=1 npm run test:live:http   # A+D, B, C, E over HTTP through Next
CHRONOCASE_DISPOSABLE_DB=1 CHRONOCASE_TEST_ENGINES=1 npm run test:live        # the same in Chromium
```

GitHub Actions runs the shared, API and engine suites on Postgres 16, a secret scan on every push, and
the web build, browser checks and live Chromium journeys.

## How the problem statement is covered

| Problem | What ChronoCase does |
|---|---|
| 1 · Ticket context | One BookingCase per agency and booking reference. A new contact links to earlier ones by reference (OCR slips like O→0 and I→1 fixed only in the number) or by same-agency similarity, and carries a repeat count. Two-level intent (for example `REFUND::STATUS`), marked selected, suggested or overridden. Full timeline. |
| 2 · Routing and ownership | ZEN decision table on region, priority and agents on shift; the rule ID and a readable reason are stored and shown to staff. Assign, reassign, unassign and transfer. Views: triage, my queue, by region, by intent, linked case, escalations. |
| 3 · Side conversations | Supplier and agency threads with explicit TO/CC and a routing address. Recipients never change on transfer or reassignment, and every message keeps the recipient list it went to. Internal notes stay staff-only. |
| 4 · SLA and escalation | Slack = time to the earlier of the cancellation deadline and check-in, minus closed days on the regional calendar, desk outages, a Finance or DMC reserve and a priority reserve. HEALTHY, AT_RISK, BREACHED; queues ordered by Q-score; auto-escalation at 30 minutes or less; escalation is idempotent; the Escalation Manager claims. |
| 5 · Insights | c-TF-IDF themes per intent with this week against last week and example tickets, plus a per-case digest. |
| 6 · Data access | Everything persists in PostgreSQL. Lists are paged; the Lead's CSV export streams every row with no cap (55,010 rows in about half a second on the demo seed). |
| MVP-7 · Roles | Requester, agent, Escalation Manager and Lead. Agency scope is enforced in the API: a requester asking for another agency's ticket gets 404, a forbidden action 403, a stale change 409. Finance is a workflow step and queue, not a login role. |

The click-by-click script for journeys A to E is in the
[demo runbook](docs/frontend-demo-runbook.md).

## Scaling, sync and retention

- **Scale.** Ticket lists are paged in SQL (`limit`, `offset`, `total`) and ordered by the stored
  Q-score, which the SLA sweep keeps current. Bulk access goes through the streamed `COPY` export, so
  memory stays flat whatever the row count.
- **Near-realtime sync.** Every write and every SLA sweep publishes a small `ticket.changed` event;
  `GET /api/events` streams them over Server-Sent Events to viewers in the same organization (and, for
  an agency, only its own tickets). Clients refetch through the normal routes, and polling of the list
  endpoints stays as the fallback. One API instance uses an in-process bus; with several, the same
  events go through Postgres `LISTEN/NOTIFY`.
- **Tenants.** An Organization sits above agencies and staff, every query is scoped to the signed-in
  user's organization, and branding (product name, logo, colours) lives on the Organization, so one
  deployment can serve more than one customer. TBO is the demo organization.
- **Production behaviour.** One error body with a request id everywhere, JSON request logs, security
  headers, CORS limited to the web origin, a sign-in rate limit, liveness and readiness checks, and a
  graceful shutdown. See [docs/API.md](docs/API.md#production-behaviour).
- **Retention.** PostgreSQL is the hot tier with full history. `npm run archive` in `packages/engines`
  copies resolved and closed tickets older than 90 days to a ZSTD Parquet file with a manifest, using
  DuckDB. Source rows are kept; the demo never purges.

## Assumptions

- **Sign-in:** passwordless demo login with a signed token, loopback only. No real identity provider.
- **One organisation:** a single TBO organisation with isolated agencies, not multi-tenant SaaS.
- **Simulated time and availability:** agent shifts, desk outages and the frozen clock are simulated.
  Regional calendars cover Gulf Friday/Saturday weekends, UAE holidays and Eid (marked provisional, since
  the dates follow moon sighting) and EU weekends and bank holidays.
- **Intent:** weighted travel phrase rules first, then the nearest labelled example in embedding space.
  The requester can pick an intent, and an agent can override it; the ticket records which one happened.
- **Similarity:** FastEmbed (bge-small), auto-link at 0.82 and suggest at 0.65, same agency, last 14 days.
  These thresholds are provisional until checked against labelled examples. Where the model can't be
  downloaded, a hash n-gram embedder takes over and `/api/engines/health` says so.
- **Finance:** a workflow step. Moving a ticket to the Finance queue holds it as PENDING and adds the
  2-hour Finance reserve to its slack; moving it back clears both.
- **No outbound email:** side-conversation messages are stored with their recipients; nothing is sent.

## AI assistance

AI coding agents wrote most of this code from the four design documents. The contributors will list
the tools and what each one did before submission.
