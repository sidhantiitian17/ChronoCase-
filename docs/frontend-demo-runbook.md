# ChronoCase · demo acceptance and recording runbook

Use the organizer's OpsDesk brief as the requirement baseline, the selected deck for the proposed implementation, and the design reference only for gaps. Verified means tested at the ref and layer stated. On [`main@ce6e13b`](https://github.com/sidhantiitian17/ChronoCase-/commit/ce6e13b), [the full-stack workflow](https://github.com/sidhantiitian17/ChronoCase-/actions/runs/49796646735/job/153417744508) passed the 55K setup, Chromium and HTTP journeys A–E, and the secret scan. Record the writable journeys on a disposable local seed. The public judging deployment is a separately pinned synthetic build; health and read-only views can be checked without changing its shared ticket data.

A clean joint checkout of frontend `44f4282` and backend `ac33d78` ran against new PostgreSQL 16.16 data. The engines were mounted by the API itself, with no local plugin patch. All four live HTTP checks passed (A+D together, C, E, and B). The export returned **55,011 synthetic ticket rows** after creating one refund and before creating the B routing ticket. One Insight example resolved to its exact ticket ID. This run used **hash-ngram fallback**, not FastEmbed. Separately, [GitHub Actions ran live Chromium A–E successfully](https://github.com/sidhantiitian17/ChronoCase-/actions/runs/49606592052/job/152764125749) on frontend `f269ad0` and backend `ac33d78`. Rerun on the joint review branch before recording.

## Problems 1–6: evidence checklist

| Problem | Pass condition | Evidence on this draft |
| --- | --- | --- |
| 1 · Ticket context | DXB creates a third refund contact on TBOH-77419; the two DXB priors appear; a LON ticket with the same reference never appears. Show two-level intent, whether selected/suggested/overridden, and the timeline. | Linkage and isolation pass in fixture. Live creation and server-side isolation also pass over HTTP; record the intent path used in the actual demo. |
| 2 · Routing and ownership | Route an urgent ticket using region, priority and simulated availability for Journey B. Show a stored rule reason and demonstrate assignment, reassignment and unassignment. Queue views include triage, my queue, by region, by intent and linked cases. | Live HTTP check passed for urgent MEA routing, on-shift owner, audit reason and assign/unassign. |
| 3 · Side conversations | Open explicit supplier and agency recipient sets; transfer/reassign. Show unchanged TO/CC and per-message recipient snapshot. External recipient views must not display internal notes. | Supplier transfer, independent agency thread, reload and requester exclusion pass in fixture. Live HTTP transfer and reread passed on #90213, from EU Ops to MEA Ops. |
| 4 · SLA and escalation | With the shared clock frozen, 5 hours to LCD minus 2 hours Finance reserve = 180 minutes slack. Show AT_RISK and the queue/timeline update, manager claim, and one event on retry. | A+D Chromium fixture and idempotency unit check pass; API adapter escalation uses mock HTTP. Live HTTP escalation/claim and reread passed; a full server-restart check remains separate. |
| 5 · Insights | Lead opens this week's themes with representative source tickets. If showing trend or digest, verify values against the seeded dataset. | Live HTTP themes returned examples and the sampled example resolved to its own ticket. Verify any displayed trend/digest separately. |
| 6 · Data access | Ticket/comments/links survive restart. Show an export or query beyond 3,000 without an arbitrary UI cap; count output records. Document scaling, near-realtime sync and retention. | Live HTTP export returned 55,011 synthetic rows. This is a test result, not a prescribed threshold or production benchmark. |

**MVP 7 · Roles and release checks:** verify requester, agent, Escalation Manager and lead views, server-side authorization independent of UI controls, input validation, and empty/loading/error states on main views. Smoke-test a clean checkout before recording. Use loopback with a fresh seed for recording and writes. The public link uses synthetic, passwordless demo sign-in, not production identity. Never enter real data or send real email from the demo.

**Four assumptions for the final README:** passwordless synthetic demo login rather than real IdP; availability and regional calendars are simulated (declare any unimplemented calendar behavior); document the intent approach actually shipped, including manual override; single TBO organization with isolated agencies, not multi-tenant SaaS. Disclose AI tools by demonstrated contribution and do not claim benchmark performance or savings without measurement.

## Recording script · target 4 minutes

- **0:00–0:20 · Why booking context matters.** Open the queue. “The same booking can generate repeat contacts. ChronoCase keeps the history and travel deadline together.”
- **0:20–1:15 · A, context and isolation.** Create the third DXB refund contact for TBOH-77419. Show cases 77417 and 77418, intent, and the timeline. As DXB requester, confirm the LON case and internal notes are not visible.
- **1:15–1:55 · B, ownership.** As DXB, submit an urgent date-change ticket. Switch to an agent, filter by its booking reference, and show the stored region/priority/availability reason and owner. Unassign, then reassign.
- **1:55–2:35 · C, transfer-safe conversation.** Open live ticket #90213 as Elena; transfer EU Ops to MEA Ops. In fixture mode, use #88301 instead. Show supplier TO/CC, transfer, then log a synthetic reply and show the same recipient set and message snapshot. The agency thread is separate; no external mail is sent.
- **2:35–3:20 · D, urgency.** Show the 180-minute slack fixture, escalate, switch to manager, claim, and reload. Show the claimed ticket after signing in again. This demonstrates a server-backed reread, not a full database restart.
- **3:20–4:00 · E and close.** As Lead, open Insights, select an example and show the matching ticket. Export the CSV, quote the count from the recording run, and close on why booking context matters.

**Fallback if live B/E aren’t ready:** record A/C/D only, expand each proof and state the excluded flows up front. If the recording uses the synthetic UI, identify it as a fixture walk-through, not a live backend demo. A recording is not a substitute for the required runnable app.

## Clean rehearsal

1. Pin frontend and backend commit SHAs and run the backend README's approved seed/migrate instructions in a disposable checkout. The retired SQLite prototype is available in Git history only; the supported demo is this PostgreSQL-backed build.
2. Run the frontend setup in [the web README](../apps/web/README.md). Keep the API and UI on loopback. Use the synthetic role aliases in `packages/shared/src/fixtures.mjs`; no real data or credentials.
3. Run the shared, backend and web tests. Run A–E against the actual API without intercepting requests. Capture status counts for tests and export and note which journey or claim was not verified. Rehearse the final recording from this same pinned build.


**Retention statement.** The proposed hot tier is PostgreSQL with full history. The separate archive job copies closed tickets older than 90 days to Parquet with a manifest; the demo does not purge source tickets. Do not claim that a new archive run was independently verified in this HTTP rehearsal.

**Sync:** Live queues refresh after writes or on demand, and use signed-in events on the first loaded server page, with a 12-second polling fallback while visible. Loading additional pages pauses polling to preserve the operator’s position. For near-real-time updates at scale, publish ticket/version changes per authorized queue from PostgreSQL and reconcile on reconnect; a short conditional poll is a simpler first step. Full CSV runs through the Lead-only streaming API rather than the queue UI. On the paged API, the queue shows loaded versus matching tickets and “Load more tickets” fetches the next server offset. The older API renders client pages without a separate fetch.
