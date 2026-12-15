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
