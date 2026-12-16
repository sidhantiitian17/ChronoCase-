# ChronoCase architecture (deck stack)

Order of authority: the TBO OpsDesk problem statement first, then our selected G14 deck, then the
reference design PDF only where the deck is silent. The original Node + SQLite demo was removed from
`main` once this build passed every journey; it remains in the git history.

## Layout

| Path | What it is | Owner |
| --- | --- | --- |
| `packages/shared` | Runtime API contract: zod schemas, route table, status flow, role permissions, slack/SLA/Q-score rules, fixture IDs | Claude |
| `apps/api` | Fastify + Prisma + PostgreSQL 16 API | Claude (`claude/backend`) |
| `rules/` | GoRules ZEN decision tables (JDM): `routing_jdm.json` is the demo tenant's routing table, loaded into its organization by the seed | Claude |
| `packages/engines` | Booking resolver and similarity linking, two-level intent suggestion, c-TF-IDF themes and digest, streamed CSV export, DuckDB Parquet archive, 55K seed. Mounted into `apps/api` | Claude (`claude/engines`, merged into `claude/backend`) |
| `apps/web` | Next.js 16 screens, live HTTP journey tests and the demo runbook | Dot (`dot/frontend`) |
| `docker-compose.yml` | PostgreSQL 16 for local runs | Claude |

## Core ideas

- **Live updates.** Writes and the SLA sweep publish small `ticket.changed` events on an in-process bus;
  `GET /api/events` streams them (SSE) to viewers in the same organization and agency, and the web
  app refetches through the normal routes. Polling stays as the fallback. With several API instances,
  publish through Postgres LISTEN/NOTIFY instead; the stream format stays the same.

- **Tenants.** Organization sits above Agency and staff. Every query carries the signed-in user's
  organization, so one deployment can serve several customers; branding lives on the Organization row.
  Regions with their working calendars, team queues and the routing table are the organization's data
  too (`Region`, `Queue`, `Organization.routingRules`), loaded from a tenant file
  (`apps/api/seed-data/demo-tenant.json`, `npm run tenant:apply`). Only the workflow queues `TRIAGE`,
  `FINANCE` and `ESCALATIONS` are known to the code.

- **BookingCase is the parent.** One per (agency, booking reference). Every contact on the same
  booking becomes a ticket under it, so the third refund contact arrives linked to the first two and
  carries a repeat count. References never link across agencies, because the key includes the agency.
- **Booking reference cleanup.** `TBOH-` followed by digits; OCR slips (O to 0, I or l to 1) are fixed
  only in the numeric part. Similarity linking (same agency, 14 days; FastEmbed bge-small at 0.82 auto and
  0.65 suggest, or the offline hashed embedder at 0.6 and 0.3) joins a new contact to an existing case provisionally; the timeline records the link
  type and score. Thresholds stay provisional until checked on labelled examples. Where the model can't
  be downloaded, a hash n-gram embedder takes over and `/api/engines/health` says so.
- **Backward-pass slack.** `slack = (min(LCD, check-in) - now) - holiday - dependency - priority`,
  with 120 min for pending Finance or DMC, 120 min for URGENT and 60 min for HIGH. HEALTHY above 4 h,
  AT_RISK from 0.5 h to 4 h or on a third repeat contact, BREACHED at 0.5 h or less.
- **Q-score** orders queues: `100 / max(0.5, slack hours) + 25 x (4 - tier rank) + 15 x repeats`.
- **Routing** runs the ZEN table on region, priority and agents on shift, then assigns the on-shift
  agent with the lowest open load. The rule ID and a readable reason are saved on the ticket and in
  the timeline (staff only).
- **Status flow:** NEW to OPEN; OPEN and PENDING both ways; OPEN or PENDING to ESCALATED; OPEN,
  PENDING or ESCALATED to RESOLVED; RESOLVED to CLOSED or back to OPEN. Escalate and Claim are their
  own actions. Escalation is idempotent and writes the queue change and its timeline event in one
  transaction. Writes use the ticket `version`; a stale or forbidden transition returns 409.
- **Side conversations** (EnvelopeChannel) with suppliers or agencies keep pinned TO/CC participants and
  a routing address `env-<token>@ops.tbo.com`. Each message stores the recipient list it was delivered
  to. Reassigning or unassigning the ticket never changes participants.
- **Visibility.** Requesters see only their agency's tickets (anything else is 404), public timeline
  entries and public comments. Routing reasons, internal notes and side conversations are staff only.
- **Roles:** REQUESTER (agency), AGENT, ESCALATION_MANAGER, LEAD. Finance is a workflow step and queue,
  not a login role. Demo login is by email with a jose HS256 token.

## Running the API

Nothing secret is committed. Each machine keeps its own values in gitignored `.env` files.

```bash
cp .env.example .env                 # set POSTGRES_USER / POSTGRES_PASSWORD for the local container
docker compose up -d db
cd apps/api
cp .env.example .env                 # DATABASE_URL with the same user/password; JWT_SECRET=$(openssl rand -hex 32)
npm install
npx prisma db push
npm run seed
npm start                            # http://localhost:4000 (refuses to start without JWT_SECRET)
```

Tests wipe their database, so point them at one whose name contains `test`:
`DATABASE_URL=postgresql://<user>:<password>@localhost:5432/chronocase_test npm test`.
The tests generate their own random signing key on every run.

## Secret scanning

`scripts/secret-scan.sh` checks staged changes (or a commit range) for passwords, keys, tokens and
credential-bearing URLs. It runs as the local pre-commit hook (`scripts/install-hooks.sh`) and in CI on
every push. Placeholders such as `<set-locally>` are allowed; real values never are.

## Engines

`packages/engines` registers its routes inside the API (`registerEngines` in `buildApp`), using the
API's own login check, so role and agency rules are the same everywhere. Creating a ticket calls the
intent suggester when the requester picked no intent (stored as SUGGESTED, which staff can override)
and the resolver for similar contacts. Lead-only routes: `/api/insights/themes`,
`/api/export/tickets.csv` (Postgres COPY streamed straight to the response, no row cap). Staff:
`/api/tickets/:id/links`, `/api/tickets/:id/digest`. Resolved and closed tickets older than 90 days
can be copied to Parquet with `npm run archive` in `packages/engines` (DuckDB); source rows are kept.

## Known limits

- FastEmbed needs to download its model once. Offline, or where the model host is blocked, linking and
  themes run on the hash n-gram fallback; results are coarser and the health route reports it.
- Availability, shifts and regional calendars are simulated (`/api/sim/*`, only while the clock is frozen).
- Live updates use an in-process event bus, so they reach browsers connected to the same API instance.
  Running several instances needs the bus moved to Postgres `LISTEN/NOTIFY`.
- The sign-in rate limit is kept in memory per instance; behind several instances it belongs in the
  load balancer or a shared store.
- Demo login is passwordless and loopback only; there is no real identity provider.
