# ChronoCase architecture (deck stack)

Order of authority: the TBO OpsDesk problem statement first, then our selected G14 deck, then the
reference design PDF only where the deck is silent. The original Node + SQLite demo at the repo root
stays untouched on `main` as the runnable fallback while this build lands in tested slices.

## Layout

| Path | What it is | Owner |
| --- | --- | --- |
| `packages/shared` | Runtime API contract: zod schemas, route table, status flow, role permissions, slack/SLA/Q-score rules, fixture IDs | Claude |
| `apps/api` | Fastify + Prisma + PostgreSQL 16 API | Claude (`claude/backend`) |
| `rules/` | GoRules ZEN decision tables (JDM), starting with `routing_jdm.json` | Claude |
| `apps/web` | Next.js screens and Playwright journeys | Dot (`dot/frontend`) |
| `docker-compose.yml` | PostgreSQL 16 for local runs | Claude |

## Core ideas

- **BookingCase is the parent.** One per (agency, booking reference). Every contact on the same
  booking becomes a ticket under it, so the third refund contact arrives linked to the first two and
  carries a repeat count. References never link across agencies, because the key includes the agency.
- **Booking reference cleanup.** `TBOH-` followed by digits; OCR slips (O to 0, I or l to 1) are fixed
  only in the numeric part. Similarity linking (FastEmbed, 0.82 auto and 0.65 suggest, same agency,
  14 days) is the next milestone and its thresholds stay provisional until checked on labelled examples.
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

## Still to land (by milestone)

1. FastEmbed similarity linking and embedding-based intent suggestion (Dec 18).
2. Hold and return through the Finance queue, regional calendars with the simulation endpoint, and
   0.5 h auto-escalation (after the core, Dec 19).
3. Insights (c-TF-IDF themes, week-over-week trend, bug link, digest), streamed CSV export with
   pg-copy-streams and the DuckDB Parquet archive (separate milestone, Dec 21).
4. 55K-row seed for the export benchmark (Dec 22).
5. Near-realtime sync: 5 s polling now; SSE design written up in the README.
