# ChronoCase

**A booking-anchored case ledger for B2B travel operations.** Built for the TBO VoyageHack OpsDesk
challenge by team G14.

Today, every agency email becomes a separate ticket. ChronoCase links every contact about one hotel
booking (TBOH reference) into a single case. It routes each case by region, priority and who is on
shift, and it counts SLAs down to the check-in or last cancellation date (LCD), not a generic clock.
Linkage, intent, routing reasons, side conversations, escalation, insights and uncapped export are
built in, with no paid add-ons.

> [!IMPORTANT]
> **Demo build.** Sign-in is passwordless, all data is synthetic, and no real email is sent.
> Use the hosted demo only for judging; never enter real customer or booking data. See [Assumptions](#assumptions) and [docs/PRODUCT.md](docs/PRODUCT.md) for what a
> production rollout adds.

---

## Run it

One command, on a machine with Node.js 22+ and Docker:

```bash
./scripts/setup.sh --bulk
```

On the first run it does the following:

1. Writes gitignored `.env` files with freshly generated secrets.
2. Starts PostgreSQL 16 in Docker and creates the schema.
3. Seeds the demo journeys, and with `--bulk` also 55,000 synthetic tickets.
4. Builds the web app, then serves the API on `http://127.0.0.1:4000` and the web app on **http://127.0.0.1:3101**.

Ctrl+C stops both. Later runs keep your data; add `--reseed` to start fresh. With your own Postgres,
use `DATABASE_URL=postgresql://… ./scripts/setup.sh --no-docker`. `--help` lists every option.

Manual steps, if you'd rather run each piece yourself: see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#running-the-api) and
[apps/web/README.md](apps/web/README.md).

**Everything in containers:** copy `.env.example` to `.env`, set `POSTGRES_PASSWORD` and `JWT_SECRET` (`openssl rand -hex 32`), then `docker compose up --build`. It runs Postgres, the API and the web app together on http://localhost:3000, pushes the schema and seeds the demo on first boot (`SEED_BULK=1` adds the 55K tickets). This path is checked end to end before each review build; see [docs/DOCKER.md](docs/DOCKER.md). `setup.sh --no-docker` with your own Postgres also works, and CI runs it on every push to a `claude/` or `dot/` branch.

### Demo accounts (no password)

| Role | Sign in as | Sees |
|---|---|---|
| Requester, Al Riyadh (DXB) | `agency.dxb@alriyadh.ae` | own agency's tickets only |
| Requester, Britannia (LON) | `agency.lon@britannia.co.uk` | own agency's tickets only |
| Requester, Najd Journeys (RUH) | `agency.ruh@najdjourneys.sa` | own agency's tickets only |
| Agent, MEA desk | `tariq.agent@tbo.com` | org queues |
| Agent, EU desk | `elena.agent@tbo.com` | org queues |
| Escalation Manager | `priya.em@tbo.com` | escalation queue, claim |
| Lead | `vikram.lead@tbo.com` | all queues, Insights, export |

The demo clock is frozen at `2026-12-17T08:00Z` so the SLA countdowns in the journeys are repeatable.
The click-by-click script for journeys A to E is in [docs/frontend-demo-runbook.md](docs/frontend-demo-runbook.md).

### Tests

```bash
(cd packages/shared && npm test)                      # contract, status flow, SLA and Q-score rules
(cd packages/engines && npm test)                     # resolver, intent, themes, embedder fallback
(cd apps/api && DATABASE_URL=…/chronocase_test npm test)            # API, roles, agency isolation
(cd packages/engines && DATABASE_URL=…/chronocase_test npm run test:api)  # engine routes, 55K export, archive
(cd apps/web && npm test && npm run test:browser)     # screens and Playwright journeys
```

Test databases must have `test` in their name, because the suites wipe them. CI runs the API and
engine suites against Postgres on every push, along with a secret scan.

To time the app on 55K tickets, start it with `./scripts/setup.sh --bulk` and run
`node scripts/perf.mjs`; results and method are in [docs/PERF.md](docs/PERF.md). The spoken demo
is in [docs/DEMO-SCRIPT.md](docs/DEMO-SCRIPT.md).

---

## Screens and judge preview

Open the [hosted judging demo](https://chronocase-g14.vercel.app/) and choose **Live API** before signing in. It uses a shared synthetic database, so ticket state can differ from the recording. Regional calendars can be viewed there, but clock and outage changes are disabled. For a repeatable recording or any destructive tests, use a fresh local seed instead.

- **Operations queue:** filter by booking reference, see deadlines and SLA bands, and page through matching tickets.
- **Ticket detail:** follow linked contacts, review routing and ownership, and inspect the escalation timeline.
- **Side conversations:** see separate supplier and agency threads and the supplier recipients retained after transfer.
- **Insights:** open the theme’s example tickets, compare weekly counts, and export the matching records as CSV.

For exact clicks, see the [spoken demo script](docs/DEMO-SCRIPT.md) and the [frontend walkthrough](apps/web/README.md#ui-walkthrough).

Actual screenshots from the public synthetic deployment:

- [Live queue and SLA bands](docs/img/chronocase-judge-queue.jpg)
- [Booking history, routing and timeline](docs/img/chronocase-judge-case.jpg)
- [Weekly Insights and CSV export](docs/img/chronocase-judge-insights.jpg)

## Problems 1–6: what's built

| # | Problem | What ChronoCase does | Where |
|---|---|---|---|
| 1 | Tickets without context | **BookingCase** is the parent: one per agency plus TBOH reference. The third refund contact arrives already linked to the first two, with a repeat count. OCR slips in references (O→0, I/l→1) are cleaned. The API can preview same-agency similarity candidates within 14 days when a usable reference is missing; confidence bands are provisional (0.60/0.30 on the demo hash engine and 0.82/0.65 on FastEmbed). The standard create form requires a booking reference, so the demo proves deterministic TBOH linkage, not unattended fuzzy matching. Intent is **two-level** (`REFUND::SUPPLIER_PENALTY_WAIVER`): the requester picks it, or it is suggested by weighted rules and then nearest labelled example, and staff can override it. A full activity timeline records status, assignment, links, escalation and intent changes. | `packages/engines/src/resolver.mjs`, `intent.mjs`; `apps/api` create route |
| 2 | Routing & ownership | A GoRules ZEN decision table on region, priority and agents on shift; the on-shift agent with the lowest open load gets the ticket. The rule ID and a readable reason are stored and shown to staff. Staff can assign, reassign and unassign. Views: triage, my queue, region queue, intent filter, linked-case (by booking), escalations. Queues sort by Q-score, not FIFO. | `rules/routing_jdm.json`, `apps/api/src/routing.mjs` |
| 3 | Side conversations | Supplier and agency threads have their own pinned TO/CC list and a routing address. Each message stores the exact list it went to. Transfer, reassign and unassign never change the recipients. Internal notes and public replies are separate, and requesters never see internal notes or side conversations. | `apps/api` envelopes routes |
| 4 | SLA & escalation | Backward-pass **slack** = time to min(LCD, check-in) minus regional holiday closures, minus 120 min for a pending Finance or DMC dependency, minus a priority reserve. The bands are HEALTHY, AT_RISK and BREACHED, shown on the queue and swept every minute. Breaches auto-escalate. **Escalate** is its own action (idempotent): it moves the ticket to the Escalation Manager queue and records it on the timeline, and the manager claims it. | `packages/shared` rules, `apps/api` sweep |
| 5 | Feedback loop | Insights for the week: c-TF-IDF themes over ticket text, week-on-week trend, sample tickets and a suggested link to a known product bug. A 3-bullet digest of a case's linked history is generated with no manual stitching. All of it runs locally, with no paid AI calls. | `packages/engines/src/insights.mjs` |
| 6 | Data & archival | Tickets persist in PostgreSQL. A lead-only CSV export streams straight from Postgres `COPY` with **no row cap**: 55,010 rows (10.1 MB) in about 0.3 s. At 55K tickets queue pages take 20–35 ms and Insights about 15 ms from cache ([measured](docs/PERF.md)). A DuckDB job copies resolved or closed tickets older than 90 days to ZSTD Parquet, with a manifest. How this scales to near-realtime sync and large extracts is in the data-path doc. | `packages/engines/src/export.mjs`, `packages/engines/scripts/archive_parquet.py`, [docs/DATA-PATH.md](docs/DATA-PATH.md) |
| 7 | Roles & access | Requester, Agent, Escalation Manager and Lead, enforced on the server for every route. A requester asking for another agency's ticket gets 404, so its existence is never revealed. Every request is validated against shared zod schemas. | `packages/shared/src/transitions.mjs` |

Measured numbers come from our integration runs on synthetic data (55,010 tickets, a laptop-class container), not from a
production benchmark. Evidence for each journey is in [docs/frontend-demo-runbook.md](docs/frontend-demo-runbook.md).

**Stretch goals built:** live queue updates over Server-Sent Events with polling as the fallback;
**macros** (canned replies) that are suggested by the ticket's intent (exact intent first, then its
family, then general replies) and filled in with the requester, booking and agent; **CSAT**, where the
requester rates a resolved ticket once and the Lead and Escalation Manager see the average,
distribution, scores by intent and the low scores; staff can suggest a new intent from requester-visible conversation, and suppliers can read and, when enabled, reply on a single expiring thread link; and signed **webhooks** on `ticket.created` and
`ticket.updated`, with three attempts and a delivery log ([API.md](docs/API.md#macros-csat-and-webhooks)).

**Not built (stated honestly):** production sign-in, sending real email, self-serve sign-up for new
companies, and billing. The API already has an `Organization` above agencies and scopes every query
to it, and it pushes ticket changes over Server-Sent Events ([API.md](docs/API.md)); the demo seeds one
organisation.

---

## Assumptions

The organisers asked us to state these:

1. **Demo login, not a real identity provider.** Sign-in is by email only and returns a 12-hour signed
   token. Roles are enforced on the server. SSO/OIDC is on the [product roadmap](docs/PRODUCT.md).
2. **Simulated availability and regional calendars.** Agent shifts, regional weekends and holidays,
   and outages are synthetic. A frozen demo clock can be moved from a staff-only simulation panel,
   which works only when the API runs with `CHRONOCASE_SIM=1` (the demo setup sets it; production leaves it off).
3. **Intent = rules first, then lightweight ML.** Weighted phrase rules decide clear cases, and the rest
   go to the nearest labelled example by sentence embedding. The result says which method decided, and
   staff can override it. The demo runs the hashed n-gram embedder (`CHRONOCASE_EMBEDDER=hash`, the Docker
   default) so it works offline and gives the same answers every run. Unset it and the engine uses FastEmbed
   `bge-small-en-v1.5` on CPU once the model has downloaded. `/api/engines/health` says which one is active.
4. **One seeded organisation.** The demo seeds TBO.com with isolated agencies inside it. The data
   model and every API query are already scoped per organisation, but onboarding other companies
   (sign-up, SSO, billing) is roadmap, not built.

---

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    A[Agency requester]
    S[Agent / Escalation Manager / Lead]
  end
  A & S --> W[Next.js 16 web<br/>apps/web]
  W -- "/api/* proxy, bearer token in memory" --> API

  subgraph API[Fastify 5 API · apps/api]
    AUTH[JWT auth + role permissions]
    T[Tickets, timeline, comments]
    R[Routing<br/>GoRules ZEN table]
    SLA[SLA slack + sweep<br/>auto-escalate]
    ENV[Side conversations<br/>pinned recipients]
    subgraph ENG[packages/engines]
      RES[Booking resolver<br/>OCR clean + similarity]
      INT[Two-level intent<br/>rules + embeddings]
      TH[c-TF-IDF themes<br/>trend, digest]
      EX[Streamed CSV export]
    end
  end
  API --> PG[(PostgreSQL 16<br/>Prisma)]
  EX -- "COPY TO STDOUT" --> PG
  RES & INT & TH --> FE[FastEmbed bge-small<br/>local CPU · fallback n-gram]
  PG -- "archive job: closed > 90 days" --> PQ[(DuckDB → ZSTD Parquet<br/>archive + manifest)]
  SH[packages/shared<br/>zod contract] -.-> W & API
```

| Path | What it is |
|---|---|
| `packages/shared` | Runtime contract used by both API and web: zod schemas, status flow, role permissions, SLA and Q-score rules |
| `apps/api` | Fastify + Prisma + PostgreSQL API, routing, SLA sweep, side conversations, simulation panel |
| `packages/engines` | Resolver and linking, intent, themes and digest, export, archive, 55K seed |
| `rules/` | GoRules ZEN routing decision table |
| `apps/web` | Next.js screens for all four roles, and the Playwright journeys |
| `docs/` | [Architecture](docs/ARCHITECTURE.md) · [API](docs/API.md) · [Data path](docs/DATA-PATH.md) · [Licences](docs/LICENSES.md) · [Product roadmap](docs/PRODUCT.md) · [Demo runbook](docs/frontend-demo-runbook.md) |

The first prototype (Node 24 + SQLite) was removed from `main` on 16 Dec 2026, once this build passed every
journey. It stays in the git history.

---

## Cost and complexity versus paying per add-on

The brief offers two expensive paths: pay for each add-on, or glue on third-party APIs. For
comparison, these are Zendesk's public list prices (India pricing page, annual billing, USD per agent
per month, read on 15 Dec 2026):

| Capability in the brief | Zendesk route | ChronoCase |
|---|---|---|
| Ticketing, views, roles | Suite Professional **$115** | built in |
| AI assist (classify, summarise) | Copilot add-on **$50** | built in: intent, linking, digest run locally on CPU, so there's no per-call charge |
| Automated AI resolutions | **$2.00** each beyond the plan's allowance | not needed for the brief's scope |
| Workforce / availability routing | Workforce Engagement add-on **$50** | built in: shift- and load-aware ZEN routing |
| Linking by TBOH | third-party marketplace app | built in, first-class |
| Higher API limits | add-on, price on request | no artificial limits; the 55K export streams in about 0.3 s |
| Extra storage / archive | add-on, price on request | Parquet archive at about 0.97 MB per 45K tickets |

For a 50-agent desk on the Zendesk route that comes to **$215 per agent per month**, about **$10,750 a month**,
before automated resolutions, API or storage add-ons. ChronoCase's running cost is the hosting only: one
small VM for the API and web, plus managed PostgreSQL. **It makes no inference-provider calls.** We have not
priced a specific cloud, so that figure is for the reader's own hosting quote. Zendesk prices are from
[zendesk.com/in/pricing](https://www.zendesk.com/in/pricing/featured/) and change over time.

---

## AI tools used

| Tool | What it did |
|---|---|
| **Claude Code (Claude Opus)** | Architecture with the team. Backend API, shared contract, routing and SLA rules, the engines package (resolver, intent, themes, export, archive), tests, CI, secret scanning, the QA review and these docs. |
| **Google Antigravity, Codex** | The first Node + SQLite prototype (now only in git history). |
| **ChatGPT (Dot)** | Frontend implementation (`apps/web`), interaction design, browser and live HTTP test authoring, and the demo runbook. |
| **Playwright CLI / Chromium** | Browser test execution, including fixture checks and the live journeys against seeded PostgreSQL. |

Every AI-written change went through the same tests and secret scan as hand-written code. No
benchmark or savings figure here is claimed without a measurement on the synthetic data.

## Security notes

- No secrets in the repo: `.env` files are generated locally, and `scripts/secret-scan.sh` runs in
  the pre-commit hook and in CI.
- Server-side permission checks on every route, plus agency isolation (another agency's ticket → 404).
- Every input is validated with shared zod schemas, list page sizes are capped, and SQL goes through Prisma or parameterised queries.
- The bearer token is kept in browser memory, never in localStorage.
- Known demo limits are tracked in [docs/PRODUCT.md](docs/PRODUCT.md#security-hardening-before-real-customers).
