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

### Tenant configuration: regions, calendars, queues, routing

Nothing customer-specific is in code. Each organization owns, as data:

- **Regions** with a working calendar: `code`, `name`, `offsetMinutes` (local UTC offset), `weekendDays`
  (0 = Sunday) and `holidays` `[{ date: "YYYY-MM-DD", name, provisional? }]`. An agency's `region` and
  an agent's `region` are codes from this list, and the SLA's holiday reserve reads the agency region's
  calendar.
- **Queues**: `code`, `name`, `kind`. `SYSTEM` queues (`TRIAGE`, `FINANCE`, `ESCALATIONS`) drive the
  workflow and every organization has them; `TEAM` queues are its own (the demo has `MEA_OPS`, `EU_OPS`).
- **Routing table**: a GoRules JDM decision (inputs `agentsOnShift`, `region`, `priority`; outputs
  `queue`, `ruleId`, `why`). Without one, new tickets go to `TRIAGE` (rule `R-DEFAULT`); a table that
  names a queue the organization lacks sends the ticket to `TRIAGE` too.

`GET /api/org/config` (any signed-in user) returns `{ organization, regions, queues }` (`OrgConfig` in
`packages/shared`), queues in display order. Build region and queue pickers from it. Region and queue
codes are upper-case letters, digits and `_`. A transfer to, a list filter on, or a simulated outage in a
code the organization doesn't have answers 400 (`queue: unknown queue`, `region: unknown region`).

The demo tenant is `apps/api/seed-data/demo-tenant.json`. To add or update a tenant, write a file in
the same format and run `npm run tenant:apply -- path/to/tenant.json` in `apps/api` (it validates the
file and the routing table before writing; users and agencies are not touched).

## Errors

`{ "error": { "code", "message", "requestId" } }`. Codes: 400 `BAD_REQUEST` (invalid input or JSON),
401 `UNAUTHORIZED`, 403 `FORBIDDEN` (role not allowed), 404 `NOT_FOUND` (ticket missing, outside the
requester's agency or another organization, or no such route), 409 `CONFLICT` (stale version or a
transition that isn't allowed), 413 `PAYLOAD_TOO_LARGE` (bodies are capped at 256 KB), 415
`UNSUPPORTED_MEDIA_TYPE`, 429 `RATE_LIMITED` (with `Retry-After`), 500 `INTERNAL` (no internal detail),
503 `UNAVAILABLE`. Every response carries `X-Request-Id`; a caller may send its own (letters, digits,
`._:-`, up to 64 characters). Quote it when reporting a problem; it is on every server log line.

## Production behaviour

- **Sign-in rate limit:** per client address (`LOGIN_LIMIT_PER_IP`, default 60 a minute) and per account
  (`LOGIN_LIMIT_PER_EMAIL`, default 20 a minute). Over the limit: 429 with `Retry-After` in seconds.
- **CORS:** only the origins in `WEB_ORIGIN` (comma separated) get CORS headers; a preflight from any
  other origin gets 403.
- **Headers:** `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, a deny-all CSP and
  `Cache-Control: no-store` on every response; `Strict-Transport-Security` when `HSTS=1` (HTTPS only).
- **Logs:** JSON lines (pino) at `LOG_LEVEL`, one per request with its id, method, path, status and
  time. Authorization headers and query strings (where the events ticket travels) are never logged.
- **Health:** `GET /api/health` answers while the process is up (liveness). `GET /api/ready` checks the
  database and answers 503 while it is unreachable or the server is stopping (readiness).
- **Shutdown:** on SIGTERM or SIGINT the server reports not ready, closes live streams, lets requests
  and the running SLA sweep finish, and disconnects from the database (10 s at most).

## Live updates (Server-Sent Events)

1. `POST /api/events/ticket` (signed in) returns `{ ticket, expiresInSeconds: 60 }`. The ticket only
   opens the stream; it is refused everywhere else.
2. `new EventSource('/api/events?ticket=' + ticket)` (or send the normal `Authorization` header with a
   streaming fetch). The server sends `retry: 5000` and a comment every 25 s to keep proxies open.
3. Events (`LiveEvent` in packages/shared), named by `event:`:
   - `ticket.changed`: `{ id, at, ticketId, agencyId, version, status, queue, slaState, reason }`, where
     `reason` is `created`, `escalate`, `claim`, `assign`, `transfer`, `dependencies`, `status`,
     `intent`, `comments`, `envelopes`, `envelope-message`, `sla-changed` or `auto-escalated`.
     Refetch that ticket and the visible list; no ticket text is sent.
   - `refresh`: `{ id, at, reason }` with `clock`, `outage` or `reset` from the demo drawer. Refetch everything.
4. Each viewer gets only events from their organization, and a requester only their agency's tickets.
5. On error or disconnect, get a new ticket and reconnect, and keep polling the lists (for example every
   30 s) as the fallback. Events are not replayed after a reconnect, so refetch once on reconnect.

## Endpoints

| Method and path | Who | What |
|---|---|---|
| `POST /api/auth/login`, `GET /api/me` | anyone | demo sign-in (rate limited), current user with organization and branding |
| `GET /api/org/config` | signed in | the organization's branding, regions with calendars, and queues |
| `GET /api/health`, `GET /api/ready` | anyone | liveness; readiness (database reachable, not stopping) |
| `POST /api/events/ticket`, `GET /api/events` | signed in | live updates over Server-Sent Events (see above) |
| `GET /api/tickets?view=triage\|mine\|queue\|escalations\|all` | signed in | lists, highest Q-score first; requesters always get only their agency. Filters: `queue`, `status` (narrows the view, never widens it), `region`, `intent` (L1 or L1::L2), `bookingRef` (linked-case view). Paged: `limit` (1 to 500, default 200) and `offset`; the reply has `total` and `nextOffset` (null on the last page) |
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
| `GET /api/sim` | staff | simulation drawer state; `controls.enabled` says whether the writes below are on, `controls.reset` whether this user may reset |
| `POST /api/sim/clock`, `POST /api/sim/outages` | staff | move the demo clock, add a desk outage. Need `CHRONOCASE_SIM=1` (else 403) and a frozen clock (`CLOCK_NOW`, else 409) |
| `POST /api/sim/reset` | Lead | reseed the demo data; same two conditions. Wipes the database, so production leaves `CHRONOCASE_SIM` unset |
| `POST /api/ops/sla-sweep` | staff | recompute SLA bands now (the server also sweeps every minute) |
| `GET /api/engines/health` | signed in | which embedder is active (FastEmbed or the offline fallback) |
| `POST /api/intent/suggest`, `POST /api/link/preview` | requester, agent | intent suggestion and link preview while typing |
| `GET /api/tickets/:id/links`, `GET /api/tickets/:id/digest` | staff | linked contacts with scores, three-bullet case digest |
| `GET /api/tickets/:id/intent-suggestion` | staff | intent suggested again from the title, description, the 10 newest requester-visible comments and the 10 newest agency side-conversation messages (internal notes and supplier threads are not read); `changed` is true only when a keyword rule backs a different intent, never on a nearest-example guess alone |
| `GET /api/insights/themes` | Lead | top themes this week with sample tickets and week-over-week change |
| `GET /api/export/tickets.csv` | Lead | streamed CSV of every ticket, no row cap |
| `GET /api/macros` | staff | the organization's macros (canned replies) |
| `POST /api/macros`, `POST /api/macros/:id`, `DELETE /api/macros/:id` | Lead | create, update, delete a macro; titles are unique per organization (409) |
| `GET /api/tickets/:id/macros` | agent, EM | macros for this ticket's intent, filled in, best match first |
| `POST /api/tickets/:id/macros/:macroId/apply` | agent, EM | post the macro as a reply (or an internal note); an edited `body` wins over the template |
| `POST /api/tickets/:id/csat` | requester | rate a resolved or closed ticket 1 to 5 with an optional comment; once per ticket (409 otherwise) |
| `GET /api/insights/csat?days=30` | Lead, EM | responses, average, distribution, average by intent family, latest low scores |
| `GET /api/webhooks`, `POST /api/webhooks` | Lead | list; add a webhook (the signing secret is returned only once) |
| `POST /api/webhooks/:id`, `DELETE /api/webhooks/:id` | Lead | change URL, events or pause (`active: false`); delete |
| `GET /api/webhooks/:id/deliveries`, `POST /api/webhooks/:id/test` | Lead | last 50 deliveries with the receiver's status; send a ping and wait for it |
| `POST /api/envelopes/:id/supplier-links` | Agent, EM, Lead | signed reply links for each pinned recipient of a supplier side conversation (`SupplierLinks`) |
| `GET /api/supplier/threads/:token` | link holder, no sign-in | that one thread: subject, booking reference, pinned recipients, messages, `canReply` (`SupplierThread`) |
| `POST /api/supplier/threads/:token/messages` | link holder, no sign-in | `{ body }`, 1 to 5,000 characters; 201 with the thread; 403 when replies are off, 409 when closed, 429 over 20 a minute |

## Macros, CSAT and webhooks

**Macros.** A macro has a title, a body, an `internal` flag and a list of intents, each a full intent
(`REFUND::PARTIAL`) or a family (`REFUND`). On a ticket, macros whose intents include the ticket's intent
come first (`EXACT`), then those for the same family (`FAMILY`), then general macros with no intents
(`GENERAL`); macros for other intents are not offered. Within a group, the most used come first. The
body can use `{{requester.name}}`, `{{agency.name}}`, `{{bookingRef}}`, `{{agent.name}}`, `{{ticket.id}}`
and `{{checkIn}}`; unknown placeholders are left as written. Applying a macro posts a normal comment
(an internal note needs the same permission as any internal note) and the timeline names the macro.
The demo tenant's macros live in `apps/api/seed-data/demo-tenant.json` and `npm run tenant:apply` upserts
them by title.

**CSAT.** When a ticket is RESOLVED or CLOSED, its detail has `csatEligible: true` for a requester of that
agency. One rating per ticket; it shows as `csat` on the detail for everyone and as a public
`CSAT_SUBMITTED` timeline entry.

**Webhooks.** Each delivery is a `POST` with a JSON body (`WebhookPayload` in `packages/shared`: event,
time, organization slug and the ticket's id, status, queue, priority, SLA band, intent, agency code,
booking reference, version and the change reason). No ticket text is sent; receivers fetch details
through the API. Headers: `X-ChronoCase-Event`, `X-ChronoCase-Delivery` (the delivery id, for
de-duplication), `X-ChronoCase-Timestamp` (Unix seconds) and `X-ChronoCase-Signature`, which is
`sha256=` plus the hex HMAC-SHA256 of `timestamp + "." + body` with the webhook's secret. Check the
signature and reject timestamps older than five minutes.

A 2xx answer counts as delivered. Anything else, a timeout (5 s) or a network error is retried twice
(after 2 s and 10 s), and every delivery records its attempts, last status and error. URLs must be
`https://` on a public host, and the host is resolved again before every attempt, so a webhook cannot
reach private, loopback or cloud-metadata addresses; redirects are not followed. For a receiver on
your own machine, start the API with `WEBHOOK_ALLOW_PRIVATE=1`, which also allows `http://`. At most 10
webhooks per organization. Deliveries run in the API process; with several instances, move them to a
queue (see Scaling notes).

**Supplier reply links.** A supplier side conversation can hand each pinned recipient a link to a
page that shows only that thread. The token is `v1.<payload>.<signature>`: the payload names the
participant, the envelope and the expiry, and the signature is an HMAC-SHA256 with a key derived from
`JWT_SECRET`, so no token is stored. A link works only while its recipient is still pinned on a
supplier conversation and before it expires (`SUPPLIER_LINK_TTL_HOURS`, default 168). A wrong,
tampered, foreign or expired token is always a plain 404, so a link reveals nothing about other
tickets. A reply is stored as a normal side-conversation message from that recipient, delivered to the
routing address, appears in the ticket timeline and pushes a live update to staff. Recipients never
change. `SUPPLIER_PORTAL_REPLIES=0` makes every link read-only; the public preview runs that way. Token
paths are redacted in the request log, and responses carry `Cache-Control: no-store`.

## Problem statement checklist (backend side)

| Problem | What the API does | Where |
|---|---|---|
| 1 Context-rich tickets | title, description, agency, TBOH, priority, two-level intent, check-in and LCD; links by booking reference within one agency (OCR-style O→0, I/l→1 cleanup on the number only) and by same-agency similarity; timeline of status, assignment, links, escalations | `POST /api/tickets`, `packages/engines` resolver and intent |
| 2 Routing and ownership | GoRules ZEN decision table on region + priority + agents on shift; rule ID and reason stored and shown to staff; assign, reassign, unassign, transfer; triage, my queue, region, intent and linked-case views | `rules/routing_jdm.json`, `apps/api/src/routing.mjs` |
| 3 Side conversations | supplier and agency envelopes with explicit pinned recipients and a routing address; recipients never change on transfer or reassignment; internal notes vs public replies; signed reply links let a supplier answer in the thread without an account | envelopes, comments, `apps/api/src/supplier.mjs` |
| 4 Travel-aware SLA and escalation | slack = time to LCD or check-in minus regional closed days, desk outages, Finance/DMC reserve and priority reserve; HEALTHY, AT_RISK, BREACHED; Q-score ordering; auto-escalation at 30 min slack or less; manual escalate and claim | `packages/shared` calendars, `apps/api/src/sla.mjs`, `sweep.mjs` |
| 5 Insight loop | c-TF-IDF themes per intent, week over week, sample tickets, suggested bug link, case digest | `packages/engines` insights |
| 6 Data access | PostgreSQL persistence; streamed COPY export with no row cap (55,010 rows in about half a second on the demo seed); closed tickets older than 90 days are copied to ZSTD Parquet with DuckDB (source rows kept) | `packages/engines` export and `scripts/archive_parquet.py` |
| 7 Roles | requester, agent, Escalation Manager, Lead; agency scope enforced in the API, not in the UI | `packages/shared` transitions and permissions |

## Scaling notes

- **Large extracts:** the export streams `COPY ... TO STDOUT` straight to the response, so memory stays flat
  whatever the row count. Beyond that, the same query can write to object storage on a schedule, and the
  Parquet archive is already queryable with DuckDB.
- **Near-realtime sync:** `GET /api/events` streams `ticket.changed` events over Server-Sent Events (see
  Live updates above), with polling of the list endpoints as the fallback. With several API instances the
  events move to Postgres `LISTEN/NOTIFY` on the case-event table, which every state change already writes
  in the same transaction.
- **Retention for the demo:** open and recent tickets stay in Postgres; closed tickets older than 90 days
  are copied to Parquet (`npm run archive` in `packages/engines`); source rows are kept.
