# ChronoCase · demo acceptance and recording runbook

Use the organizer's OpsDesk brief as the requirement baseline, the selected deck for the proposed implementation, and the design reference only for gaps. Verified means tested at the ref and layer stated. The current frontend evidence is from `dot/frontend@1141c67`: production build, five Node checks and three Chromium checks. A, C and D use synthetic browser-local fixtures; the live adapter check uses intercepted HTTP. None of those checks prove the real Fastify/Postgres path.

## Problems 1–6: evidence checklist

| Problem | Pass condition | Evidence on this draft |
| --- | --- | --- |
| 1 · Ticket context | DXB creates a third refund contact on TBOH-77419; the two DXB priors appear; a LON ticket with the same reference never appears. Show two-level intent, whether selected/suggested/overridden, and the timeline. | Linkage and isolation pass in fixture. Live creation, intent proposal/override and server-side isolation pending. |
| 2 · Routing and ownership | Route an urgent ticket using region, priority and simulated availability for Journey B. Show a stored rule reason and demonstrate assignment, reassignment and unassignment. Queue views include triage, my queue, by region, by intent and linked cases. | Shared shape reviewed; no runnable B journey at current frontend ref. |
| 3 · Side conversations | Open explicit supplier and agency recipient sets; transfer/reassign. Show unchanged TO/CC and per-message recipient snapshot. External recipient views must not display internal notes. | Supplier transfer, independent agency thread, reload and requester exclusion pass in fixture. Live action and persistence pending. |
| 4 · SLA and escalation | With the shared clock frozen, 5 hours to LCD minus 2 hours Finance reserve = 180 minutes slack. Show AT_RISK and the queue/timeline update, manager claim, and one event on retry. | A+D Chromium fixture and idempotency unit check pass; API adapter escalation uses mock HTTP. Server transaction, claim and reload/restart pending. |
| 5 · Insights | Lead opens this week's themes with representative source tickets. If showing trend or digest, verify values against the seeded dataset. | Not verified. |
| 6 · Data access | Ticket/comments/links survive restart. Show an export or query beyond 3,000 without an arbitrary UI cap; count output records. Document scaling, near-realtime sync and retention. | Not verified on this frontend. 55K is a team benchmark target, not an organizer threshold or the observed result. |

**Roles and release checks:** verify requester, agent, Escalation Manager and lead views, server-side authorization independent of UI controls, input validation, and empty/loading/error states on main views. Smoke-test a clean checkout before recording. Keep demo auth loopback-only. Never send real email from the demo.

**Four assumptions for the final README:** passwordless synthetic demo login rather than real IdP; availability and regional calendars are simulated (declare any unimplemented calendar behavior); document the intent approach actually shipped, including manual override; single TBO organization with isolated agencies, not multi-tenant SaaS. Disclose AI tools by demonstrated contribution and do not claim benchmark performance or savings without measurement.

## Recording script · target 4 minutes

- **0:00–0:20 · Why booking context matters.** Open the queue. “The same booking can generate repeat contacts. ChronoCase keeps the history and travel deadline together.”
- **0:20–1:15 · A, context and isolation.** Create the third DXB refund contact for TBOH-77419. Show cases 77417 and 77418, intent, and the timeline. As DXB requester, confirm the LON case and internal notes are not visible.
- **1:15–1:55 · B, ownership.** If live and verified, show an urgent ticket routed by region, priority and availability, and the stored reason. Show reassignment/unassignment briefly. Otherwise name this cut instead of using mocked evidence.
- **1:55–2:35 · C, transfer-safe conversation.** Open synthetic ticket 88301 or the pinned backend equivalent. Show supplier TO/CC, transfer, then show the same recipient set and message snapshot. The agency thread is separate; no external mail is sent.
- **2:35–3:20 · D, urgency.** Show the 180-minute slack fixture, escalate, switch to manager, claim, and reload. State whether persistence proven is browser-local or server-backed.
- **3:20–4:00 · E and close.** If live and verified, open Insights, show example tickets and the counted export/query result. Otherwise state the cut and close on the actual demonstrated scope and the difference between booking context and isolated tickets.

**Fallback if live B/E aren’t ready:** record A/C/D only, expand each proof and state the excluded flows up front. If the recording uses the synthetic UI, identify it as a fixture walk-through, not a live backend demo. A recording is not a substitute for the required runnable app.

## Clean rehearsal

1. Pin frontend and backend commit SHAs and run the backend README's approved seed/migrate instructions in a disposable checkout. Preserve the existing root Node/SQLite demo as a separate fallback.
2. Run the frontend setup in [the web README](../../apps/web/README.md). Keep the API and UI on loopback. Use the synthetic role aliases in `packages/shared/src/fixtures.mjs`; no real data or credentials.
3. Run the shared, backend and web tests. Run A–E against the actual API without intercepting requests. Capture status counts for tests and export and note which journey or claim was not verified. Rehearse the final recording from this same pinned build.
