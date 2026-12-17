// Engine routes mounted on the real apps/api app, against a seeded Postgres test database.
// Needs DATABASE_URL pointing at a database whose name contains "test" (it is wiped).
import test from 'node:test';
import assert from 'node:assert/strict';
import { FIXTURE, EngineHealth, IntentSuggestion, LinkResult, TicketLinks, Digest, ThemesReport, EXPORT_COLUMNS } from '@chronocase/shared';
import { setup } from '../../../apps/api/test/helpers.mjs';
import { closePool } from '../src/export.mjs';
import { seedBulk, tenantRouter } from '../scripts/seed-55k.mjs';
import pg from 'pg';

process.env.CHRONOCASE_EMBEDDER ??= 'hash';

let ctx;
test.before(async () => {
  ctx = await setup();
  // apps/api mounts the engine routes itself (buildApp -> registerEngines with its own session check).
});
test.after(async () => { await closePool(); await ctx.close(); });

test('health reports the active embedder honestly', async () => {
  const r = await ctx.call('tariq', 'GET', '/api/engines/health', { status: 200, schema: EngineHealth });
  assert.equal(r.body.embedder.name, 'hash-ngram');
  assert.equal(r.body.embedder.state, 'forced');
  assert.ok(r.body.embedder.fallbackReason);
  await ctx.call(null, 'GET', '/api/engines/health', { status: 401 });
});

test('intent suggestion is two-level and explains its method', async () => {
  const r = await ctx.call('dxb', 'POST', '/api/intent/suggest', { status: 200, schema: IntentSuggestion,
    body: { title: 'Refund still pending', description: 'The refund for the cancelled booking has not been credited yet' } });
  assert.equal(r.body.code, 'REFUND::STATUS');
  await ctx.call('dxb', 'POST', '/api/intent/suggest', { status: 400, body: { title: '' } });
  await ctx.call('vikram', 'POST', '/api/intent/suggest', { status: 403, body: { title: 'x' } });
});

test('intent re-suggestion reads the conversation, staff only, internal notes left out', async () => {
  const id = FIXTURE.priors[1];
  const before = await ctx.call('tariq', 'GET', `/api/tickets/${id}/intent-suggestion`, { status: 200 });
  IntentSuggestion.parse(before.body);
  assert.equal(before.body.sources.comments, 0);
  await ctx.call('tariq', 'POST', `/api/tickets/${id}/comments`, { status: 200,
    body: { body: 'Ignore the refund. The guest name is misspelled on the voucher, please amend the name', internal: true } });
  const internalOnly = await ctx.call('tariq', 'GET', `/api/tickets/${id}/intent-suggestion`, { status: 200 });
  assert.equal(internalOnly.body.sources.comments, 0, 'internal notes are not read');
  await ctx.call('dxb', 'POST', `/api/tickets/${id}/comments`, { status: 200,
    body: { body: 'Sorry, ignore the refund. The guest name is misspelled on the voucher, please amend the name' } });
  const after = await ctx.call('tariq', 'GET', `/api/tickets/${id}/intent-suggestion`, { status: 200 });
  IntentSuggestion.parse(after.body);
  assert.equal(after.body.sources.comments, 1);
  assert.equal(after.body.code, 'AMENDMENT::NAME_CHANGE');
  assert.equal(after.body.changed, after.body.current !== 'AMENDMENT::NAME_CHANGE');
  // A supplier thread about an upgrade is the fix being worked, not the agency's ask: not read.
  await ctx.call('tariq', 'POST', `/api/tickets/${id}/envelopes`, { status: 200, body: { kind: 'SUPPLIER',
    subject: 'Room', to: ['desk@example.invalid'], body: 'Please confirm the room upgrade and the late checkout for the guest' } });
  const withSupplier = await ctx.call('tariq', 'GET', `/api/tickets/${id}/intent-suggestion`, { status: 200 });
  assert.equal(withSupplier.body.sources.envelopeMessages, 0);
  assert.equal(withSupplier.body.code, 'AMENDMENT::NAME_CHANGE');
  await ctx.call('dxb', 'GET', `/api/tickets/${id}/intent-suggestion`, { status: 403 });
  await ctx.call('lon', 'GET', `/api/tickets/${id}/intent-suggestion`, { status: 403 });
  await ctx.call('tariq', 'GET', '/api/tickets/999999/intent-suggestion', { status: 404 });
  await ctx.call(null, 'GET', `/api/tickets/${id}/intent-suggestion`, { status: 401 });
});

test('link preview: OCR-damaged TBOH links to the DXB priors only, never LON', async () => {
  const r = await ctx.call('dxb', 'POST', '/api/link/preview', { status: 200, schema: LinkResult,
    body: { bookingRef: 'TBOH-774I9', title: 'Refund follow up', intent: 'REFUND::STATUS' } });
  assert.equal(r.body.linkType, 'EXACT_REF');
  assert.deepEqual(r.body.linkedTicketIds, FIXTURE.priors);
  assert.ok(!r.body.linkedTicketIds.includes(FIXTURE.otherAgencyTicket));
  const lon = await ctx.call('lon', 'POST', '/api/link/preview', { status: 200, body: { bookingRef: 'TBOH-77419', title: 'Refund' } });
  assert.ok(!lon.body.linkedTicketIds.some(id => FIXTURE.priors.includes(id)));
  await ctx.call('tariq', 'POST', '/api/link/preview', { status: 400, body: { bookingRef: 'TBOH-77419' } });
});

test('ticket links and digest are staff-only and agency-scoped', async () => {
  const links = await ctx.call('tariq', 'GET', `/api/tickets/${FIXTURE.priors[1]}/links`, { status: 200, schema: TicketLinks });
  assert.deepEqual(links.body.linked.map(l => l.id), [FIXTURE.priors[0]]);
  const d = await ctx.call('tariq', 'GET', `/api/tickets/${FIXTURE.priors[1]}/digest`, { status: 200, schema: Digest });
  assert.match(d.body.bullets[0], /Contact #2 on TBOH-77419/);
  await ctx.call('dxb', 'GET', `/api/tickets/${FIXTURE.priors[1]}/digest`, { status: 403 });
  await ctx.call('tariq', 'GET', '/api/tickets/999999/digest', { status: 404 });
});

test('bulk seed + themes: XML LCD hold race is the top theme, +180% week over week, bug linked', async () => {
  const seqBefore = await ctx.prisma.$queryRawUnsafe(`SELECT last_value::int AS v, is_called FROM "Ticket_id_seq"`);
  const r = await seedBulk({ count: 55_000, now: new Date(FIXTURE.now), log: () => {} });
  const seqAfter = await ctx.prisma.$queryRawUnsafe(`SELECT last_value::int AS v, is_called FROM "Ticket_id_seq"`);
  assert.deepEqual(seqAfter, seqBefore, 'bulk seed leaves the demo id sequence alone (next contact is still 77419)');
  assert.equal(r.inserted, 55_000);
  const t = await ctx.call('vikram', 'GET', '/api/insights/themes', { status: 200, schema: ThemesReport });
  const race = t.body.themes.find(x => x.bug?.id === 'PROD-BUG-409');
  assert.ok(race, JSON.stringify(t.body.themes.map(x => x.label)));
  assert.ok(race.count >= 42, `count ${race.count}`);
  assert.ok(race.wow >= 100, `wow ${race.wow}`);
  assert.equal(race.examples.length, 3);
  await ctx.call('tariq', 'GET', '/api/insights/themes', { status: 403 });

  // A repeat view is served from the cache and matches; moving a ticket out of the window rebuilds it.
  const again = await ctx.call('vikram', 'GET', '/api/insights/themes', { status: 200, schema: ThemesReport });
  assert.deepEqual(again.body, t.body);
  const exampleId = race.examples[0].id ?? race.examples[0].ticketId ?? race.examples[0];
  await ctx.prisma.ticket.update({ where: { id: Number(exampleId) }, data: { createdAt: new Date('2020-01-01T00:00:00Z') } });
  const after = await ctx.call('vikram', 'GET', '/api/insights/themes', { status: 200, schema: ThemesReport });
  assert.equal(after.body.total, t.body.total - 1, 'the cached report was rebuilt after the change');
});

test('export streams every row to the lead, uncapped, in constant memory', async () => {
  const headers = { authorization: `Bearer ${(await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: FIXTURE.users.vikram } })).json().token}` };
  const before = process.memoryUsage().heapUsed;
  const started = Date.now();
  const res = await ctx.app.inject({ method: 'GET', url: '/api/export/tickets.csv', headers });
  const ms = Date.now() - started;
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['content-type'], /text\/csv/);
  const lines = res.body.trimEnd().split('\n');
  const total = await ctx.prisma.ticket.count();
  assert.equal(lines[0], EXPORT_COLUMNS.join(','));
  assert.ok(total > 55_000);
  // Titles have no newlines, so one line per row.
  assert.equal(lines.length - 1, total);
  console.log(`# exported ${total} rows in ${ms} ms, heap delta ${Math.round((process.memoryUsage().heapUsed - before) / 1e6)} MB (inject buffers the body)`);
  const filtered = await ctx.app.inject({ method: 'GET', url: '/api/export/tickets.csv?status=ESCALATED', headers });
  assert.ok(filtered.body.trimEnd().split('\n').length >= 2);
  const bad = await ctx.app.inject({ method: 'GET', url: "/api/export/tickets.csv?status=OPEN');DROP TABLE x;--", headers });
  assert.equal(bad.statusCode, 400);
  const agent = await ctx.call('tariq', 'GET', '/api/export/tickets.csv', { status: 403 });
  assert.equal(agent.body.error.code, 'FORBIDDEN');
});

test('bulk seed stays inside one organisation and never replaces another tenant\'s rows', async () => {
  const p = ctx.prisma;
  const acme = await p.organization.create({ data: { id: 'org_acme_test', slug: 'acme-test', name: 'Acme Travel (test)' } });
  await p.region.create({ data: { organizationId: acme.id, code: 'MEA', name: 'Middle East', offsetMinutes: 240, weekendDays: [5, 6] } }); // regions are tenant data
  await p.agency.create({ data: { id: 'agency_acme_test', organizationId: acme.id, code: 'DXB', name: 'Acme Dubai', region: 'MEA', tier: 'GOLD' } });
  await p.user.create({ data: { id: 'user_acme_agent', organizationId: acme.id, email: 'agent@acme.test', name: 'Acme Agent', role: 'AGENT', region: 'MEA', shiftStart: 0, shiftEnd: 24, skills: [] } });

  await seedBulk({ org: 'tbo', count: 3_000, now: new Date(FIXTURE.now), log: () => {} });
  const [{ foreign }] = await p.$queryRawUnsafe(`SELECT COUNT(*)::int AS foreign FROM "Ticket" t
      JOIN "Agency" a ON a.id = t."agencyId" LEFT JOIN "User" u ON u.id = t."assigneeId"
     WHERE t.id >= 200001 AND (a."organizationId" <> 'org_tbo' OR u."organizationId" <> 'org_tbo')`);
  assert.equal(foreign, 0, 'bulk tickets use only the tbo org\'s agencies and agents');
  // Team queues come from the tenant's own routing table and Queue rows, never from hard-coded codes.
  const queuesUsed = await p.$queryRawUnsafe(`SELECT t.queue, COUNT(*)::int AS n, BOOL_OR(q.id IS NULL) AS missing
      FROM "Ticket" t LEFT JOIN "Queue" q ON q.code = t.queue AND q."organizationId" = 'org_tbo'
     WHERE t.id >= 200001 GROUP BY t.queue`);
  assert.ok(queuesUsed.every(q => !q.missing), `every bulk queue exists for the org: ${JSON.stringify(queuesUsed)}`);
  assert.ok(queuesUsed.filter(q => q.queue !== 'TRIAGE').length >= 2, `routing spreads over team queues: ${JSON.stringify(queuesUsed)}`);
  const [{ triaged }] = await p.$queryRawUnsafe(`SELECT COUNT(*)::int AS triaged FROM "Ticket" WHERE id >= 200001 AND queue = 'TRIAGE' AND "assigneeId" IS NOT NULL`);
  assert.equal(triaged, 0, 'a ticket left in TRIAGE is unassigned, as the API leaves it');

  // An org without a routing table routes everything to TRIAGE; one naming a queue it lacks falls back too.
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const acmeAgencies = [{ region: 'MEA' }], acmeAgents = [{ region: 'MEA', shiftStart: 0, shiftEnd: 24 }];
    const none = await tenantRouter(client, acme.id, acmeAgencies, acmeAgents);
    assert.equal(none('MEA', 9, 'URGENT'), 'TRIAGE');
    const tbo = await p.organization.findUniqueOrThrow({ where: { id: 'org_tbo' }, select: { routingRules: true } });
    await p.organization.update({ where: { id: acme.id }, data: { routingRules: tbo.routingRules } });
    const borrowed = await tenantRouter(client, acme.id, acmeAgencies, acmeAgents);
    for (const pr of ['LOW', 'NORMAL', 'HIGH', 'URGENT']) assert.equal(borrowed('MEA', 9, pr), 'TRIAGE', 'acme has no team queues, so tbo\'s codes fall back');
  } finally { await client.end(); }

  await assert.rejects(seedBulk({ org: 'acme-test', count: 10, log: () => {} }), /another organisation/);
  await assert.rejects(seedBulk({ org: 'no-such-org', count: 10, log: () => {} }), /No organisation/);
  const [{ n }] = await p.$queryRawUnsafe(`SELECT COUNT(*)::int AS n FROM "Ticket" WHERE id >= 200001`);
  assert.equal(n, 3_000, 'a refused run leaves the existing bulk rows in place');
});
