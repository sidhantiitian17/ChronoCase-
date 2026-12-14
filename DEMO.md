# ChronoCase — 4-Minute Live Demo Script

> [!WARNING]
> **SYNTHETIC DEMO ONLY — NO PRODUCTION SSO — PASSWORDLESS ROLE SWITCHING.**
> Every booking, ticket, `@*.example` email thread, and refund in this walkthrough is synthetic. `POST /api/login` performs unauthenticated demo role switching strictly over loopback (`http://127.0.0.1:3000`). Code was generated with **Google Antigravity**, with **Codex** used for orchestration and testing.

---

## Pre-Flight Setup

1. Ensure **Node.js `>=24.0.0`** is installed (for built-in `node:sqlite`) and `npm ci` has been run.
2. Optionally reset `./chronocase.sqlite` to re-seed fresh 55,000 synthetic tickets, then start the server:
   ```bash
   rm -f chronocase.sqlite chronocase.sqlite-shm chronocase.sqlite-wal
   npm start
   ```
3. Open `http://127.0.0.1:3000` with the **Operator Sign-In** gate (`#login-gate`) visible.

### Demo Accounts Quick Reference

| Account | Role | Agency / Region | Used In |
| --- | --- | --- | --- |
| `dxb` | `requester` | `DXB` / `UAE` | Segment 2 (Agency isolation, `TBOH-77419`, create ticket) |
| `lon` | `requester` | `LON` / `UK` | Optional isolation contrast (`99104` belongs to `LON`) |
| `tariq` | `agent` | `null` / `UAE` | Segments 2 & 3 (Refund request, `88301` hold/return/thread/transfer) |
| `elena` | `agent` | `null` / `EMEA` | Segments 3 & 4 (Reply preserving pinned CC, escalate `99104`) |
| `priya` | `em` | `null` / `APAC` | Segment 4 (Quick-claim `99104`, EM Console simulation) |
| `vikram` | `lead` | `null` / `APAC` | Segment 5 (Read-only Lead Insights `Hotelbeds XML` `42` vs `15` & Lead-only CSV export) |
| `finance` | `finance` | `null` / `EMEA` | Segment 6 (Dual-control refund approval/execution, self-approval block) |

---

## 4-Minute Walkthrough Script

### 0:00 – 0:30 | Loopback Guardrails & 55k Seeded Engine
- **Show:** **Operator Sign-In** (`#login-gate`) at `http://127.0.0.1:3000`.
- **Say:**
  > "ChronoCase is a local synthetic loopback demo on Node.js 24 and built-in SQLite—zero external APIs or runtime npm dependencies. Routing, SLA slack, Q-score, and keyword intent classification use handwritten deterministic JS rules—not GoRules ZEN, not FastEmbed, and no LLM. It boots with 55,000 synthetic tickets, loopback binding, `HttpOnly; SameSite=Strict` cookies, CSRF checks, and passwordless role switching (no production SSO) for this walkthrough."
- **Do:** Click `dxb (requester)` on `#login-gate`.

---

### 0:30 – 1:25 | Agency Isolation, 3-Ticket Lineage (`TBOH-77419`), & Refund Initiation (`dxb` → `tariq`)
- **Show:** Header `#stat-total` (scoped below `55000` for `DXB`) and confirm LON ticket `99104` is absent.
- **Do:**
  1. Click **Linked & Priors** (`[data-view="linked"]`).
  2. Point out `TBOH-77419` showing **`3 case(s)`**: priors `77417`, `77418`, and active `77419` (Al Riyadh Grand Hotel).
  3. Open `77419`: point out the public comment (`Please refund duplicate debit of 850.00 USD on TBOH-77419.`) and confirm `tariq`'s internal note (`supplier folio confirms double capture`) is hidden from `dxb`.
  4. In **Comments**, select `public`, enter `DXB agency confirms guest awaits refund`, click **Post Note**, and close the drawer.
  5. Click **New Ticket** (`#open-create-btn`), enter `TBOH-DXB-101`, title `Atlantis duplicate capture refund`, description `Please reimburse duplicate charge before LCD`, select `REFUND`, and submit. Observe `#stat-total` increment by `1`.
  6. Switch user via `#role-switcher` to **`tariq`** and click **Switch**.
  7. In **Triage Queue**, search `77419`, open `77419`, enter `85000` cents (`$850.00`) and key `ui-refund-77419-1` under **Refunds Ledger**, submit **Request Refund** (`PENDING_FINANCE`), close drawer, and click **Reset**.
- **Say:**
  > "Requesters see only their agency's tickets, public comments, and verified bookings—and booking dates override client-supplied LCD/check-in inputs. When `tariq` initiates a refund in integer cents with an idempotency key, replaying that key never creates a duplicate ledger entry."

---

### 1:25 – 2:15 | Hold/Return, Pinned-CC Thread & Transfer (`tariq` → `elena`)
- **Do:**
  1. Click **My Queue** (`[data-view="my"]`) as `tariq` and open `88301` (Dubai Marina Resort amendment in `R104`).
  2. Click **Hold** (`ON_HOLD` / `PAUSED`), then **Return** (`RETURNED`).
  3. Under **Agency & Supplier Threads**, start a thread:
     - **To:** `supplier@dubai.example`
     - **Cc:** `pinned-lead@tbo.example,audit@tbo.example`
     - **Message:** `Opening supplier thread for 88301`
  4. Under **Transfer**, set queue `ESCALATIONS` and owner `elena`, submit **Transfer**, and close the drawer.
  5. Switch user to **`elena`** (`agent`), open **My Queue**, and open `88301`.
  6. Reply on the `supplier@dubai.example` thread with `Elena follow-up after transfer` without re-entering CC.
- **Point out:** `Cc: pinned-lead@tbo.example,audit@tbo.example` persists automatically on the thread and reply. Close the drawer.

---

### 2:15 – 2:55 | Escalation & Quick-Claim (`elena` → `priya`)
- **Do:**
  1. As `elena`, go to **Triage Queue**, search `99104`, open the drawer, click **Escalate** (`ESCALATED`, `ESCALATIONS`, `URGENT`), and close the drawer.
  2. Switch user to **`priya`** (`em`), search `99104` in **Triage Queue**, and click inline **Claim** (`[data-quick-claim-id="99104"]`) — only `em` can claim escalated tickets.
  3. *(Optional)*: Open **EM Console** (`[data-view="em"]`) to show the SLA Clock Simulation form (`Hours`, `Holiday calendar`, `Owner available`).

---

### 2:55 – 3:35 | Read-Only Lead Insights & Lead-Only CSV Export (`vikram`)
- **Do:**
  1. Switch user to **`vikram`** (`lead`). Point out `#stat-total` reflects all `55000+` seeded and created tickets.
  2. Click **Lead Insights** (`[data-view="lead"]`).
  3. Point out **`Hotelbeds XML`** showing **`42`** current-week vs **`15`** previous-week cases (`PROD-BUG-409` tag).
  4. Click **Export CSV** (`#export-csv-btn`) to stream the `55000+` row CSV ledger (`chronocase-export.csv`).
- **Say:**
  > "`vikram` (`lead`) is strictly read-only across all ticket mutations and is the only role permitted by `GET /api/export` to export CSV (non-lead roles receive `403`), with formula-injection escaping."

---

### 3:35 – 4:00 | Dual-Control Refunds & Boundaries Close (`finance`)
- **Do:**
  1. Switch user to **`finance`** and click **Finance Ledger** (`[data-view="finance"]`).
  2. Open `77419`: click **Approve** (`APPROVED`), then **Execute** (`EXECUTED`, ticket moves to `RESOLVED`). Close drawer.
  3. Search `88301` in **Triage Queue**, request a `$100.00` (`10000` cents) refund with key `ui-fin-self-88301`, then click **Approve** on that same refund—point out the error banner blocking self-approval (`Independent finance approver required`).
- **Say:**
  > "Finance enforces dual-control separation of duties and a 100,000-cent per-booking refund cap. Everything here runs locally on Node 24 SQLite and handwritten deterministic JS rules—with the included offline `archive.py` / DuckDB 2.0.1 archival CLI and `test_archive.py` suite."

---

## Automated Companion Suites & Archive CLI

```bash
# Run Node.js suites (domain, server + imported backend-rules, ui)
npm test

# Run Playwright browser journeys (requires Chromium or CHROME_PATH)
npm run test:browser

# Run all Node.js suites plus journeys.mjs
npm run test:all

# Run offline DuckDB 2.0.1 Parquet archive unit & CLI tests
python3 -m unittest test_archive.py

# Export minimized CLOSED/RESOLVED tickets (>90d) to ZSTD Parquet
python3 archive.py --db chronocase.sqlite --output archive.parquet --days 90 --aggregate --group-by agency,status
```
