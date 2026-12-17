# ChronoCase · spoken demo script (about 4½ minutes)

This is the script to read while recording. It follows journeys A to E from the OpsDesk brief and names the problem each step proves. The evidence behind each claim, and the fallback if a live journey is not ready, is in Dot's [frontend demo runbook](frontend-demo-runbook.md).

All accounts are synthetic. Sign-in is passwordless: select **Live API**, pick the account in **Demo account**, and press **Connect to API**. Repeat after any full page reload. Never use real customer data or real email in the recording.

## Before you record

1. Start from a clean seed so the ticket numbers below are right:
   ```
   ./scripts/setup.sh --bulk --reseed
   ```
   This loads the demo journeys plus 55,000 synthetic tickets, builds the web app and serves it on http://127.0.0.1:3101 with the API on port 4000. The clock is frozen at 17 Dec 2026, 08:00 UTC (13:30 in India), so the SLA numbers are the same every run.
2. Open http://127.0.0.1:3101 in a clean browser window at 1440 × 900 or wider, so all three panes fit.
3. Do one silent rehearsal, then run `./scripts/setup.sh --bulk --reseed` again, because the rehearsal creates tickets and moves #90213.

| Account in the dropdown | Who | Role |
|---|---|---|
| DXB | agency.dxb@alriyadh.ae, Al Riyadh Travel, Dubai | Agency (requester), MEA, Platinum |
| LON | agency.lon@britannia.co.uk, Britannia Holidays, London | Agency (requester), EU, Gold |
| TARIQ | tariq.agent@tbo.com | Agent, MEA Ops |
| ELENA | elena.agent@tbo.com | Agent, EU Ops |
| PRIYA | priya.em@tbo.com | Escalation Manager |
| VIKRAM | vikram.lead@tbo.com | Ops Lead |

## Timing

| Time | Journey | Problem |
|---|---|---|
| 0:00–0:20 | Opening | |
| 0:20–1:20 | A · one booking, one history | 1 · ticket context |
| 1:20–2:00 | D · deadline-aware SLA and escalation | 4 · SLA and escalation |
| 2:00–2:40 | B · routing and ownership | 2 · routing and ownership |
| 2:40–3:25 | C · side conversations survive a transfer | 3 · side conversations |
| 3:25–4:20 | E · themes for the lead, full export | 5 · insights, 6 · data access |
| 4:20–4:30 | Close | |

D comes straight after A because it uses the ticket A creates.

## Script

### 0:00 · Opening

**Do:** Show the sign-in screen.

**Say:** "A hotel booking at TBO can produce five or six contacts before check-in, from the agency, the supplier and finance. Today each one lands as a separate ticket. ChronoCase keeps every contact about one booking together, with the deadline that actually matters: the last cancellation date."

### 0:20 · A · one booking, one history (Problem 1)

**Do:**
1. Select **Live API**, choose **DXB**, and press **Connect to API**.
2. Under **Create ticket**, type booking reference `TBOH-774I9` (capital I in place of the 1, as an OCR'd PDF often gives it) and title `Refund still not received`. Leave Intent on **Suggest intent** and Priority on **NORMAL**. Press **Get intent hint**, then **Use suggested intent**, then **Create ticket**.
3. Open the new ticket. Point at **Linked contacts**: #77417 and #77418.
4. Point at **Intent** (family and sub-type, with how it was chosen) and at **Timeline**.

**Say:** "This agency has written about this booking twice already. Even with the reference mistyped, ChronoCase cleans it up and links the two earlier contacts from the same agency within 14 days. The intent is suggested in two levels, family and sub-type, and the agent can override it."

**Do:** Press **Sign out of demo**, choose **LON**, connect, and show the ticket list.

**Say:** "A London agency has a ticket with the same booking reference. It never sees Dubai's history, and Dubai never sees London's. That isolation is enforced by the API, not by hiding buttons."

### 1:20 · D · deadline-aware SLA and escalation (Problem 4)

**Do:**
1. Sign out, choose **TARIQ**, connect. In **Filter by booking reference** type `TBOH-77419`, press **Apply filters** and open the newest ticket (#77419, the one from step A).
2. Point at the SLA line: **At risk · 180 min slack**.
3. Press **Escalate**.
4. Sign out, choose **PRIYA**, connect, press **Escalations** in the sidebar, open #77419 and press **Claim ticket**. Reload, select **Live API**, and connect as **PRIYA** again. Filter by `TBOH-77419` and reopen the ticket to verify the claim.

**Say:** "The SLA is not a fixed timer. The last cancellation date is 13:00 UTC, five hours away. Finance needs two hours to process a refund, so the real slack is three hours, and the ticket is at risk now. Tariq escalates, Priya claims it, and after a reload the claim is still there because it lives in Postgres."

### 2:00 · B · routing and ownership (Problem 2)

**Do:**
1. Sign out, choose **DXB**, connect. Create a ticket on booking `TBOH-66001`, title `Guest arriving early, need date change`, Intent **AMENDMENT::DATE_CHANGE**, Priority **URGENT**, then **Create ticket**.
2. Sign out, choose **TARIQ**, connect, filter by booking reference `TBOH-66001`, press **Apply filters** and open the ticket.
3. Point at **Ownership**: the owner and the routing reason.
4. Set **Assignee** to **Unassigned**, press **Save assignment**. Set it back to the owner, press **Save assignment**.

**Say:** "An urgent ticket from a Middle East agency goes to an MEA agent who is on shift right now. The rule and the reason are stored with the ticket, so a lead can see why it went there. Anyone with the right role can unassign or reassign, and every change is in the timeline."

### 2:40 · C · side conversations survive a transfer (Problem 3)

**Do:**
1. Sign out, choose **ELENA**, connect, filter by booking reference `TBOH-90213`, press **Apply filters** and open ticket #90213 (Room type mismatch, supplier contacted).
2. Open **Side conversations**. Point at the supplier thread: its To and Cc. The timeline already shows one transfer, from MEA Ops (Tariq) to EU Ops (Elena), and the follow-up sent after it went to the same To and Cc.
3. In **Ownership**, set **Transfer queue** to **MEA Ops** and press **Transfer ticket**.
4. In the supplier thread, press **Log reply** with a short synthetic reply. Point at the same To and Cc, and at the recipient snapshot on each message.

**Say:** "This ticket has already moved once, from the Middle East desk to Europe, and the supplier thread came along untouched. Elena has it open now. When the ticket moves to the Middle East team, the supplier conversation moves with it. The recipients stay exactly the same, and every message keeps a record of who it went to. The agency thread is separate, and internal notes never reach either one. Nothing here sends real email."

**Optional 20-second beat (local demo, replies enabled):** In the supplier conversation, click **Get supplier reply links** and open the participant link. Point to the unchanged **Pinned recipients**, send a short demo-only reply, then return to the agent’s ticket and click **Reload details** to show the new message. Hosted judging does not exercise public replies. Never record the token or share a live participant link in slides.

### 3:25 · E · themes for the lead, and the full export (Problems 5 and 6)

**Do:**
1. Sign out, choose **VIKRAM**, connect, open **Insights** in the sidebar.
2. Point at **Top themes**. Find the **XML / inventory sync** theme about holds released before the LCD. It is linked to PROD-BUG-409 (Hotelbeds XML LCD hold race). In our 15 Dec run it had 43 tickets this week against 15 last week (+187%); read the numbers off the screen, because they depend on the embedding model in use.
3. Open one of its example tickets.
4. Back on Insights, press **Export CSV** and wait for "CSV ready".

**Say:** "Vikram doesn't read 55,000 tickets. ChronoCase groups this week's tickets into themes, shows how each moved since last week, and links this one, which nearly tripled, to the engineering bug behind it. Every theme opens its real example tickets. And the export is the whole dataset, streamed: all 55,000-odd rows with no cap, in about a third of a second in our test run."

### 4:20 · Close

**Say:** "One booking, one history, a deadline that reflects how money actually moves, and conversations that survive a handover. That's ChronoCase."

## If something goes wrong while recording

- **A ticket number differs from this script:** the database was not reseeded after a rehearsal. Run `./scripts/setup.sh --bulk --reseed`.
- **"Connect to API" fails:** check http://127.0.0.1:4000/api/health returns `{"ok":true}`; if not, rerun setup.
- **Too many sign-in attempts:** the API allows 20 sign-ins a minute per account. Wait a minute.
- **Local setup is unavailable:** the [hosted judging demo](https://chronocase-g14.vercel.app/) is a live synthetic fallback; select **Live API** there too. The shared seed may differ from the script, and public calendar clock/outage writes are disabled. Do not rehearse destructive steps on the shared demo.
- **A live journey is broken:** follow the fallback in the [runbook](frontend-demo-runbook.md) and say on the recording which journey is shown from the fixture.
