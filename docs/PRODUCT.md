# From hackathon build to a product: roadmap

> **Status: roadmap, not built.** Everything below describes work that would be needed to run ChronoCase
> for paying customers other than TBO. None of it exists in this repository today, except where a
> line says **(exists)**. The hackathon build is deliberately a single-tenant TBO org with demo login.

## Who it is for

B2B travel distributors and large travel agencies whose support load is booking-shaped: many contacts
about one reservation, deadlines set by check-in and cancellation dates, and suppliers in the loop.
These teams are the ones that today pay per agent plus add-ons for AI, workforce routing, API volume
and storage. The pitch is that booking linkage, travel-aware SLAs and insights come built in, at a flat price.

## What a customer-ready version needs

### 1. Multi-tenancy

- **Today (exists):** an `Organization` table above Agency, with name, product name, logo and
  colours. Agencies and users belong to one organisation, every API query and the engine routes
  (linking, themes, export) are scoped to it, and `apps/api/test/tenancy.test.mjs` checks that one
  organisation can't read another's tickets. Inside an organisation, agencies stay isolated and
  another agency's ticket returns 404. The demo seeds one organisation.
- **Add:** a second safety layer so a missed `where` can't leak data:
  - a Prisma client extension that injects the organisation on every query;
  - PostgreSQL row-level security as a backstop, using `SET app.tenant_id` per request.
- **Also add:** per-organisation simulation and seed tools. Today the simulation is off unless the
  deployment sets `CHRONOCASE_SIM=1`, and only a lead can reset, but a reset still reseeds the whole
  database and the demo clock is shared by every organisation.
- **Configuration per tenant:** routing tables (ZEN JDM per tenant), intent taxonomy, regional
  calendars, SLA reserves and branding.
- **Isolation tiers:** shared database with row-level security by default; a separate schema or
  database for enterprise customers that need it.

### 2. Sign-in and identity

- Replace demo email login with:
  - OIDC/SAML single sign-on (Okta, Entra ID, Google Workspace);
  - email + password with MFA for smaller customers.
- Add SCIM provisioning so users and roles sync from the customer's directory.
- Sessions:
  - short-lived access tokens with refresh tokens;
  - revocation on logout and on role change;
  - an audit log of sign-ins.
- Agency (requester) users can sign in through the distributor's own agency portal (token exchange),
  so agencies don't need a second login.

### 3. Onboarding

- Self-serve workspace creation: org name, regions, first admin.
- Importers for existing tickets from Zendesk/Freshdesk CSV or API, mapping TBOH-style references so
  history links from day one.
- Booking-system connector (webhook or polling) to pull check-in and LCD dates instead of typing them.
- Inbound email: a per-tenant routing domain so agency emails become cases, with the envelope routing
  addresses the side conversations already use.
- A first-week checklist: invite agents, set shifts, review routing rules, label 50 tickets to tune
  intent.

### 4. Billing

- Plans priced per active agent seat, flat, with AI features included (the differentiator), plus a
  free tier for small agencies.
- Stripe Billing for subscriptions, seat counting from active agents, invoices, and tax by region (GST in India).
- Usage metering only where real cost exists, for example archive storage beyond a quota.

### 5. Hosting and operations

- **Shape:**
  - containerised API and web;
  - managed PostgreSQL with point-in-time recovery;
  - object storage for Parquet archives and attachments;
  - one region per data-residency need (India, EU, Gulf).
- **Infrastructure as code** with Terraform; staging and production environments; blue-green deploys
  from CI (which today already runs tests and a secret scan).
- **Observability:** structured logs (Fastify's pino), OpenTelemetry traces, uptime checks, and alerts
  on SLA-sweep lag.
- **Near-realtime queue updates:** the SSE design in [DATA-PATH.md](DATA-PATH.md) (Postgres
  LISTEN/NOTIFY, then Redis Streams).
- **Backups and disaster recovery:** daily verified restores; archive manifests with checksums
  **(exists)**.

### 6. Security hardening before real customers

These come from our own QA review of the demo build.

- Done in the demo build: the simulation endpoints are off unless `CHRONOCASE_SIM=1`, and reset
  is lead-only. Still to do: move the clock and outages to a lead-only role as well.
- Security headers on the API and web: HSTS, CSP, frame-ancestors, nosniff, referrer policy.
- Rate limits on sign-in and write routes; account-enumeration-safe login responses.
- Attachment scanning, a per-tenant encryption key option, and PII redaction in exports.
- Dependency and container scanning in CI, plus an external penetration test before the first
  enterprise deal.
- Compliance path: SOC 2 Type I, then Type II; a GDPR/DPDP data processing agreement; data
  deletion on request.

### 7. Support and success

- In-app help, a status page, and a shared support inbox (run on ChronoCase itself).
- Support plans: response targets by plan, and a named contact for enterprise.
- Release notes and a public roadmap; customer feedback flows into the Insights themes we already
  compute.

### 8. Legal and licensing

- Choose the repository's own licence first. It currently has none; see [LICENSES.md](LICENSES.md).
- Terms of service, privacy policy, DPA, and a sub-processor list.
- Third-party notices built from the licence audit. Nothing in the current dependency tree blocks
  commercial use.

## Suggested order

| Phase | Scope | Why first |
|---|---|---|
| 0 | Licence decision, security hardening items, SSO for one design partner | Needed before anyone outside the team logs in |
| 1 | Multi-tenancy, email ingestion, Zendesk importer | Lets a second customer try it on their own data |
| 2 | Billing, self-serve onboarding, hosting in two regions | Turns pilots into paid accounts |
| 3 | SOC 2, enterprise isolation tier, booking-system connectors | Unlocks larger distributors |
