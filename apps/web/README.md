# ChronoCase web · A+D fixture

A Next.js fixture for the refund/linkage and escalation/claim journeys. The existing root demo is not changed. The web app uses **synthetic data and browser-local state only**, not real authentication, API authorization, or durable server storage. Do not deploy it as a production app.

Install with `npm ci`; run `npm test`, then `npm run dev -- --hostname 127.0.0.1 --port 3101`. For the browser check run `npx playwright install chromium` once, then `npm run test:browser` (or set `CHROME_PATH` to a local Chromium executable).

In Dubai agency mode create a refund ticket. Verify that it links to 77417 and 77418 and does not show the London case with the same reference or the internal note. In Ops agent mode escalate 77419; in Escalation manager mode claim it and reload to check the retained event. Backend API and shared schemas will replace the fixture after the contract lands.

Journey C uses synthetic ticket 88301: record a supplier message preview, transfer the ticket from MEA Ops to Supplier disputes, and verify the supplier TO/CC and saved recipient snapshot stay unchanged while the agency thread stays separate. No messages are sent. Requesters do not see the side-conversation fixture.

## Live API mode
Select **Live API** to use the shared runtime schemas and the local Next.js API proxy. Start the Fastify branch separately; set `CHRONOCASE_API_ORIGIN` to its loopback origin (default `http://127.0.0.1:3001`) when building/running this app. The demo bearer token is kept in memory, not in localStorage. Keep this passwordless demo loopback-only. Browser fixture mode remains usable without the API. Browser tests against an intercepted HTTP contract do not verify the real Fastify server or database.
