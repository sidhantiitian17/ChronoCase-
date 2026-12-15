# Original SQLite demo (kept as a fallback)

> This is the README of the first prototype that still lives at the repo root (`server.mjs`, Node 24 + `node:sqlite`). The product build is described in the [main README](../README.md). Relative links below point at the repo root.

> [!WARNING]
> **SYNTHETIC LOOPBACK DEMO ONLY — NO PRODUCTION SSO — NOT FOR PRODUCTION USE.**
> ChronoCase uses passwordless demo login (`POST /api/login` accepts a username with no password, MFA, or production SSO), binds strictly to loopback addresses (`127.0.0.1`, `::1`, or `localhost`), and operates solely on synthetic tickets, bookings, `@*.example` threads, and simulated refunds.

> [!NOTE]
> **Provenance & Disclosure:** Application and test code was generated with **Google Antigravity**, with **Codex** used for orchestration, integration and testing. Rules and classification use **handwritten JS rules** (`domain.mjs`, `policy.mjs`) — **not** GoRules ZEN, **not** FastEmbed, and **not** production-grade authentication or infrastructure.

ChronoCase is a local-first travel operations workbench built on **Node.js `>=24.0.0`** (`node:http` and built-in `node:sqlite`), with zero runtime npm dependencies, `playwright` (`1.56.1`) in `devDependencies` for browser regression tests, and an included Python offline archival CLI (`archive.py`, `test_archive.py`) verified with **DuckDB `2.0.1`**.

---

## 1. Setup & Run

### Prerequisites
- **Node.js `>=24.0.0`** (required for built-in `node:sqlite` `DatabaseSync`)
- **npm** (`package-lock.json` is committed in the repository)
- **Chromium** (only for `test:browser` / `test:all`, via `npx playwright install chromium` or `CHROME_PATH`)
- **Python 3 + `duckdb==2.0.1`** (only for running `archive.py` / `test_archive.py`)

### Install & Start
```bash
npm ci
npm start
# Runs: node server.mjs
```

Environment variables for `server.mjs`:
- `HOST` — defaults to `127.0.0.1` (`assertLoopbackHost` in `http-utils.mjs` rejects any host other than `127.0.0.1`, `::1`, or `localhost`).
- `PORT` — defaults to `3000`.

On first boot with an empty database, `server.mjs` initializes `./chronocase.sqlite` (SQLite WAL mode) and `seeder.mjs` seeds **55,000** synthetic tickets plus curated demo bookings (`TBOH-DXB-101`, `TBOH-DXB-102`, `TBOH-LON-201`, `TBOH-LON-202`, `TBOH-SIN-301`, `TBOH-RUH-401`) and cases (`77417`–`77419`, `88301`, `99104`, and `42` current-week vs `15` prior-week `Hotelbeds XML` / `PROD-BUG-409` cases).

### Run Tests & Archive Commands
```bash
# Node.js unit & integration suites (server.test.mjs imports backend-rules.test.mjs)
npm test
# Runs: node --test integration.test.mjs travel-rules.test.mjs domain.test.mjs server.test.mjs ui.test.mjs

# Headless Chromium journeys (requires Playwright Chromium or CHROME_PATH)
npm run test:browser
# Runs: node --test journeys.mjs

# All Node.js suites plus browser journeys
npm run test:all
# Runs: node --test integration.test.mjs travel-rules.test.mjs domain.test.mjs server.test.mjs ui.test.mjs journeys.mjs

# Offline DuckDB 2.0.1 Parquet archive unit & CLI tests
python3 -m unittest test_archive.py

# Export minimized CLOSED/RESOLVED tickets (>90 days) to ZSTD Parquet (0o600) with optional aggregate counts
python3 archive.py --db chronocase.sqlite --output archive.parquet --days 90 --aggregate --group-by agency,status

# Query an existing Parquet archive using allowlisted columns
python3 archive.py --query archive.parquet --group-by agency,status
```

CI configuration in [`.github/workflows/test.yml`](./.github/workflows/test.yml) runs `npm test` and `npm run test:browser` on push and pull requests.

> [!NOTE]
> **Local verification.** The integration run passed 103 Node checks including six Chromium journeys, three additional refund history tests (node --test history.test.mjs), and nine Python archive tests. This evidence covers synthetic workflows only. Independent production security review, live integrations, and performance targets remain outstanding.

---

## 2. Demo Accounts & Role Boundaries

All seven accounts in `policy.mjs` (`USERS`), `public/app.js` (`DEMO_USERS`), `public/index.html`, `server.test.mjs`, `backend-rules.test.mjs`, `ui.test.mjs`, and `journeys.mjs` use these aligned roles:

| Username | Role | Agency / Region | Permissions & Verified Boundaries |
| --- | --- | --- | --- |
| `dxb` | `requester` | `DXB` / `UAE` | Agency-isolated state (`DXB` only), public comments only, verified booking create (`TBOH-DXB-101`, `TBOH-DXB-102`); requester `lcd`/`checkin` inputs are overridden by authoritative booking dates. Denied `GET /api/export` (`403`). |
| `lon` | `requester` | `LON` / `UK` | Agency-isolated state (`LON` only); cannot view or act on `DXB` cases (`77419`, `88301`). Denied `GET /api/export` (`403`). |
| `tariq` | `agent` | `null` / `UAE` | Triage, claim, assign, hold/return, pinned-CC supplier threads, transfer, escalate, refund initiation; With eligible coverage, UAE routing assigns `tariq` to queue `R104`. Denied `GET /api/export` (`403`). |
| `elena` | `agent` | `null` / `EMEA` | Full agent workflow: claims, transfers, replying to supplier threads (preserving pinned `to`/`cc`), escalations, and refund initiation. Denied `GET /api/export` (`403`). |
| `priya` | `em` | `null` / `APAC` | Escalation Manager: default target for `escalate` and `simulate` auto-escalation (`ESCALATIONS`), **only** role allowed to `claim` escalated tickets, SLA simulation (`hours`, `holiday`, `available`). Denied `GET /api/export` (`403`). |
| `vikram` | `lead` | `null` / `APAC` | **Read-only** across all `/api/action` mutations (`403` on all 15 action types, `400` if targeted by `assign`/`transfer`); allowed to read `/api/state`, inspect Lead Insights, and **only** role allowed to export CSV (`GET /api/export`). |
| `finance` | `finance` | `null` / `EMEA` | Dual-control refund `approve` and `execute` (`finance`-only); blocked from self-approving/self-executing own refund requests (`refund.by_user !== session.user`), bounded by `BOOKING_REFUND_CAP_CENTS` (`100000` cents per booking). Denied `GET /api/export` (`403`). |

See [DEMO.md](./DEMO.md) for the 4-minute walkthrough using these accounts.

---

## 3. Architecture & Actual Boundaries

- **Handwritten JS Rules (Not GoRules ZEN, Not FastEmbed):** SLA travel slack (`calculateTravelSlack`), SLA risk (`evaluateCaseRisk`), Q-score (`calculateQscore`), TBOH normalization (`normalizeTboh`), regional/overflow routing (`routeCase` + `routeNewCase`), RBAC (`authorizeAction`), and keyword intent classification (`classifyIntent` / `TAXONOMY_RULES`) in `domain.mjs` and `policy.mjs` are handwritten, deterministic JavaScript rules with zero LLM inference, zero GoRules ZEN, zero FastEmbed, and zero external API calls.
- **Storage & Query Cap:** Built-in `node:sqlite` (`db.mjs`, `./chronocase.sqlite`, WAL mode, `BEGIN IMMEDIATE`) handles persistence. `getStateForUser` hydrates the top `60` active tickets (`LIMIT 60`) plus linked `CLOSED`/`RESOLVED` priors rather than paginating all 55,000+ rows in UI state.
- **Lead-Only CSV Export (`GET /api/export`):** `server.mjs` enforces `ctx.session.role === ROLES.LEAD` (returning `403 { error: 'Only lead role may export CSV' }` for any non-lead user, verified by **six denial tests** in `server.test.mjs` covering `dxb`, `lon`, `tariq`, `elena`, `priya`, and `finance`, plus `401` when unauthenticated). `streamCsvExport` in `db.mjs` streams rows in 500-row batches with backpressure and `escapeCsvCell` formula-injection neutralization.
- **Included Offline Archive (`archive.py` & `test_archive.py`, DuckDB `2.0.1`):** Opens SQLite read-only (`?mode=ro`, `PRAGMA query_only = ON`) in one snapshot transaction, exports minimized `CLOSED`/`RESOLVED` tickets (`updated_at < cutoff_ms`, default `>90` days; excludes `contacts_json`, `owner`, free-text fields, and `dependencies_json`) to ZSTD Parquet via an atomic `0o700` staging directory with row-count verification and `0o600` permissions, and supports allowlisted `--aggregate` / `--query` counts.
- **Security Boundaries:**
  - Plain HTTP on loopback (`http-utils.mjs`); session cookie `cc_sid` uses `HttpOnly; SameSite=Strict; Path=/; Max-Age=86400` without `Secure`. No production SSO.
  - Session tokens are SHA-256 hashed in SQLite (`sessions`, 24h TTL, revoked on `POST /api/logout`), paired with `x-csrf-token`, `checkSameOrigin`, strict CSP (`script-src 'self'`), and a 64 KB JSON body cap (`readJsonBody`).
  - No background purge/vacuum job deletes expired/revoked `sessions`, and `audit_log` lives in the same mutable local SQLite file.


## Coverage and travel deadlines

Sign in as Priya and open EM Console. Save availability, capacity and UTC shift hours for Tariq or Elena. Start is inclusive and end is exclusive. Use 22–6 for overnight coverage. Each new booking contact goes to an eligible regional agent with the lowest utilization, or to unassigned triage. Existing assignments stay in place.

The regional closure field sets one supplier blackout starting now. Leave it blank to retain the current window or enter 0 to clear it. This demo uses manual calendars. The separate SLA simulation is a point-in-time calculation. The live clock uses persisted booking deadlines and closures every 30 seconds while the server is running. A breach at intake or on a tick transfers ownership to Priya. Resolved and closed tickets stay closed.

Booking touches count distinct tickets for the same agency and booking, including past tickets. Contacts count visible recipients separately. A third touch raises risk even when more than four usable hours remain. The default intent selection lets the server classify a new message. Users can override it.
