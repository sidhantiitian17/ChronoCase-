# ChronoCase API: endpoints, demo accounts and the problem statement checklist

The API is `apps/api` (Fastify 5 + Prisma 6 + PostgreSQL 16). Every request and response body is
validated against the runtime schemas in `packages/shared`, which the web app uses too. Engine routes
come from `packages/engines` and are mounted by `buildApp`, behind the same session check.
Run steps are in [ARCHITECTURE.md](ARCHITECTURE.md#running-the-api).

## Demo accounts

Demo auth: sign in with an email only (`POST /api/auth/login`), and the API returns a signed JWT.
There are no passwords in the demo.

| Role | Email | Sees |
|---|---|---|
| Requester (agency DXB, MEA) | `agency.dxb@alriyadh.ae` | own agency's tickets only |
| Requester (agency LON, EU) | `agency.lon@britannia.co.uk` | own agency's tickets only |
| Requester (agency RUH, MEA) | `agency.ruh@najdjourneys.sa` | own agency's tickets only |
| Agent, MEA desk | `tariq.agent@tbo.com` | org queues |
| Agent, EU desk | `elena.agent@tbo.com` | org queues |
| Agent, MEA evening desk | `omar.agent@tbo.com` | org queues |
| Escalation Manager | `priya.em@tbo.com` | escalation queue, claim |
| Lead | `vikram.lead@tbo.com` | all queues, insights, export |

Finance is a workflow step (the FINANCE queue and the Finance reserve on the SLA), not a login role.

## Organizations (tenants) and branding

Every agency and every staff user belongs to one Organization. The demo seed creates one, `tbo`
(TBO.com, product name ChronoCase). Each request is scoped to the signed-in user's organization:
lists, reads, changes, routing, similarity links, themes, the CSV export and side conversations never
cross it, and a ticket from another organization answers 404. An agency `code` is unique within an
organization, so two organizations can both have a DXB agency.

`POST /api/auth/login` and `GET /api/me` return `user.organization`:
`{ id, slug, name, branding: { productName, logoUrl, primaryColor, accentColor } }`. The web app
can take the product name, logo and colours from there instead of hard-coding them.

## Errors

`{ "error": { "code", "message" } }` with 400 invalid input, 401 not signed in, 403 role not allowed,
404 ticket missing or outside the requester's agency, 409 stale version or a transition that isn't allowed.

## Endpoints

| Method and path | Who | What |
|---|---|---|
| `POST /api/auth/login`, `GET /api/me` | anyone | demo sign-in, current user |
| `GET /api/tickets?view=triage\|mine\|queue\|escalations\|all` | signed in | lists, highest Q-score first; requesters always get only their agency. Filters: `queue`, `status`, `region`, `intent` (L1 or L1::L2), `bookingRef` (linked-case view). Paged: `limit` (1 to 500, default 200) and `offset`; the reply has `total` and `nextOffset` (null on the last page) |
| `POST /api/tickets` | requester, agent | create; classifies intent if none picked, links by booking reference or similarity, routes, computes SLA |
| `GET /api/tickets/:id` | signed in | detail; requesters get public timeline entries and public comments only, no routing, no side conversations |
| `POST /api/tickets/:id/status` | agent, EM | OPEN, PENDING, RESOLVED, CLOSED along the status flow |
| `POST /api/tickets/:id/assign` | staff | assign, reassign, or unassign (`assigneeId: null`) |
| `POST /api/tickets/:id/transfer` | staff | move queue and owner; into FINANCE holds the ticket (PENDING, Finance reserve on), out of FINANCE returns it |
| `POST /api/tickets/:id/escalate` | agent | first-class escalation to the EM queue; idempotent |
| `POST /api/tickets/:id/claim` | EM | take an escalated ticket |
| `POST /api/tickets/:id/dependencies` | agent, EM | Finance or DMC pending flags; recomputes slack |
| `POST /api/tickets/:id/intent` | agent | manual intent override |
| `POST /api/tickets/:id/comments` | signed in | public reply, or internal note (staff) |
| `POST /api/tickets/:id/envelopes`, `POST /api/envelopes/:id/messages` | agent, EM | side conversations with suppliers or agencies, explicit pinned recipients |
| `GET /api/agents` | staff | agents with region, shift and open load |
| `GET /api/sim`, `POST /api/sim/clock`, `POST /api/sim/outages`, `POST /api/sim/reset` | staff | simulation drawer; works only with a frozen clock (`CLOCK_NOW`) |
| `POST /api/ops/sla-sweep` | staff | recompute SLA bands now (the server also sweeps every minute) |
| `GET /api/engines/health` | signed in | which embedder is active (FastEmbed or the offline fallback) |
| `POST /api/intent/suggest`, `POST /api/link/preview` | requester, agent | intent suggestion and link preview while typing |
| `GET /api/tickets/:id/links`, `GET /api/tickets/:id/digest` | staff | linked contacts with scores, three-bullet case digest |
| `GET /api/insights/themes` | Lead | top themes this week with sample tickets and week-over-week change |
| `GET /api/export/tickets.csv` | Lead | streamed CSV of every ticket, no row cap |

## Problem statement checklist (backend side)

| Problem | What the API does | Where |
|---|---|---|
| 1 Context-rich tickets | title, description, agency, TBOH, priority, two-level intent, check-in and LCD; links by booking reference within one agency (OCR-style O→0, I/l→1 cleanup on the number only) and by same-agency similarity; timeline of status, assignment, links, escalations | `POST /api/tickets`, `packages/engines` resolver and intent |
| 2 Routing and ownership | GoRules ZEN decision table on region + priority + agents on shift; rule ID and reason stored and shown to staff; assign, reassign, unassign, transfer; triage, my queue, region, intent and linked-case views | `rules/routing_jdm.json`, `apps/api/src/routing.mjs` |
| 3 Side conversations | supplier and agency envelopes with explicit pinned recipients and a routing address; recipients never change on transfer or reassignment; internal notes vs public replies | envelopes, comments |
| 4 Travel-aware SLA and escalation | slack = time to LCD or check-in minus regional closed days, desk outages, Finance/DMC reserve and priority reserve; HEALTHY, AT_RISK, BREACHED; Q-score ordering; auto-escalation at 30 min slack or less; manual escalate and claim | `packages/shared` calendars, `apps/api/src/sla.mjs`, `sweep.mjs` |
| 5 Insight loop | c-TF-IDF themes per intent, week over week, sample tickets, suggested bug link, case digest | `packages/engines` insights |
| 6 Data access | PostgreSQL persistence; streamed COPY export with no row cap (55,010 rows in about half a second on the demo seed); closed tickets older than 90 days are copied to ZSTD Parquet with DuckDB (source rows kept) | `packages/engines` export and `scripts/archive_parquet.py` |
| 7 Roles | requester, agent, Escalation Manager, Lead; agency scope enforced in the API, not in the UI | `packages/shared` transitions and permissions |

## Scaling notes

- **Large extracts:** the export streams `COPY ... TO STDOUT` straight to the response, so memory stays flat
  whatever the row count. Beyond that, the same query can write to object storage on a schedule, and the
  Parquet archive is already queryable with DuckDB.
- **Near-realtime sync:** the deck plans short-interval polling of the list endpoints in the web app. The
  step after that is server-sent events fed by Postgres `LISTEN/NOTIFY` on the case-event table, which every
  state change already writes in the same transaction.
- **Retention for the demo:** open and recent tickets stay in Postgres; closed tickets older than 90 days
  are copied to Parquet (`npm run archive` in `packages/engines`); source rows are kept.
