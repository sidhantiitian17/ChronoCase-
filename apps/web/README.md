# ChronoCase web

A Next.js workbench with two modes. **Synthetic fixture** runs without a backend and keeps state in the browser. **Live API** uses Fastify and Postgres with synthetic, passwordless demo accounts. The existing root demo is unchanged. Do not deploy demo authentication as a production app.

Install with `npm ci`; run `npm test`, then `npm run dev -- --hostname 127.0.0.1 --port 3101`. For the browser check run `npx playwright install chromium` once, then `npm run test:browser` (or set `CHROME_PATH` to a local Chromium executable).

In Dubai agency mode create a refund ticket. Verify that it links to 77417 and 77418 and does not show the London case with the same reference or the internal note. In Ops agent mode escalate 77419; in Escalation manager mode claim it and reload to check the retained event. The fixture stays available without the backend; use Live API mode for the real service once it is running.

Journey C uses synthetic ticket 88301: record a supplier message preview, transfer the ticket from MEA Ops to Supplier disputes, and verify the supplier TO/CC and saved recipient snapshot stay unchanged while the agency thread stays separate. No messages are sent. Requesters do not see the side-conversation fixture.

## Live API mode
Select **Live API** to use the shared runtime schemas and the local Next.js API proxy. Start the Fastify branch separately; set `CHRONOCASE_API_ORIGIN` to its loopback origin (default `http://127.0.0.1:4000`) before both building and running this app. From a clean joint checkout, install dependencies in `packages/shared`, `packages/engines`, and `apps/api` before API generation and seeding. Use the backend [API setup and account reference](https://github.com/sidhantiitian17/ChronoCase-/blob/ac33d78/docs/API.md). The demo bearer token is kept in memory, not in localStorage. Keep this passwordless demo loopback-only. Browser fixture mode remains usable without the API. Browser tests against an intercepted HTTP contract do not verify the real Fastify server or database.

## Demo and acceptance

See the [Problems 1–6 checklist, required assumptions and recording script](../../docs/frontend-demo-runbook.md). Test the production build with `npm run build` and `npm start -- --hostname 127.0.0.1 --port 3101` before recording. `npm test` checks the fixture and client schema handling; `npm run test:browser` checks fixture journeys and intercepted HTTP, not live PostgreSQL.

For a seeded **disposable** API database, run `CHRONOCASE_DISPOSABLE_DB=1 npm run test:live:http` once against the running app. Set `DEMO_URL` for a custom loopback port. The tests create, escalate, claim and transfer synthetic records; use a fresh seed per run. `npm run test:live` exercises the same workbench through Chromium and requires a browser-enabled runner. Do not run either against a shared or production dataset.

For Journey E, sign in as the Lead demo account, open **Insights**, and use an example button to open the corresponding ticket. The CSV button calls the role-protected export; the browser prepares the returned file for download. Verify large row counts with the live HTTP test against the mounted engines and a full disposable seed. Set `CHRONOCASE_TEST_ENGINES=1` along with the existing live test settings. The UI reports hash-ngram fallback explicitly when in use.


## UI walkthrough

- **Operations queue:** the Pearl & Juniper desktop theme pairs a frosted sage sidebar with opaque ivory ticket panes and editorial headings. The cutoff watch uses the loaded queue, not a global total. Use the booking-reference filter to find a specific case. Staff can open the calendar drawer to inspect regional closures or advance the frozen synthetic clock. Such changes can recalculate SLA and escalate demo tickets.
- **Queue sync:** visible pages poll every 12 seconds. Loading more server pages pauses auto-refresh so rows don't jump; use Refresh to load a fresh first page. Event streaming is not required to run the current UI.
- **Branding:** optional build-time variables are `NEXT_PUBLIC_PRODUCT_NAME`, `NEXT_PUBLIC_PRODUCT_MARK`, `NEXT_PUBLIC_PRODUCT_TAGLINE`, `NEXT_PUBLIC_PRODUCT_LOGO` (same-origin asset path), `NEXT_PUBLIC_PRODUCT_ACCENT` and `NEXT_PUBLIC_PRODUCT_NAV` (six-digit hex). Signed-in users take the organization name and colors from the validated session. Only same-origin logo assets render. Role, organization and agency permissions still come from the API. Live region filters and queue labels are loaded from `GET /api/org/config`; the offline fixture has a separate scripted transfer.
- **Accessibility:** visible keyboard focus, textual SLA labels alongside colors, semantic queue table headers, and a native modal dialog for regional settings.
- **Keyboard entry:** Tab from page load to “Skip to content.” Queue tables have announced captions and SLA states are labeled in text. Up and Down move focus between ticket rows; Enter opens the focused ticket. Use Escape to close the calendar when it isn't applying a simulation change.
- **Response headers:** production denies framing, disables sniffing, and uses a same-origin content policy. The static Next.js build currently permits its inline hydration scripts and styles; production does not enable eval. This is not an authentication or deployment guarantee.

- **Support:** quote a Request ID shown on API errors when reporting a problem.

To rehearse a clock change in the calendar drawer, start the disposable demo API with both `CHRONOCASE_SIM=1` and a frozen `CLOCK_NOW`. Without this opt-in, the live calendar is read-only.
