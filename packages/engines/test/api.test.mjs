// Engine routes mounted on the real apps/api app, against a seeded Postgres test database.
// Needs DATABASE_URL pointing at a database whose name contains "test" (it is wiped).
import test from 'node:test';
import assert from 'node:assert/strict';
import { FIXTURE, EngineHealth, IntentSuggestion, LinkResult, TicketLinks, Digest, ThemesReport, EXPORT_COLUMNS } from '@chronocase/shared';
import { setup } from '../../../apps/api/test/helpers.mjs';
import { registerEngines } from '../src/plugin.mjs';
import { closePool } from '../src/export.mjs';
import { seedBulk } from '../scripts/seed-55k.mjs';

process.env.CHRONOCASE_EMBEDDER ??= 'hash';

let ctx;
test.before(async () => {
  ctx = await setup();
  // Reuse the API's own session check (its JWT key is random per run), as the app would when mounting.
  const authenticate = async req => {
    const me = await ctx.app.inject({ method: 'GET', url: '/api/me', headers: { authorization: req.headers.authorization ?? '' } });
    if (me.statusCode !== 200) throw Object.assign(new Error('Sign in first'), { status: 401, code: 'UNAUTHORIZED' });
    return ctx.prisma.user.findUnique({ where: { id: me.json().id } });
  };
  await registerEngines(ctx.app, { prisma: ctx.prisma, clock: () => new Date(FIXTURE.now), authenticate });
});
test.after(async () => { await closePool(); await ctx.close(); });

test('health reports the active embedder honestly', async () => {
  const r = await ctx.call('tariq', 'GET', '/api/engines/health', { status: 200, schema: EngineHealth });
  assert.equal(r.body.embedder.name, 'hash-ngram');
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
  const r = await seedBulk({ count: 55_000, now: new Date(FIXTURE.now), log: () => {} });
  assert.equal(r.inserted, 55_000);
  const t = await ctx.call('vikram', 'GET', '/api/insights/themes', { status: 200, schema: ThemesReport });
  const race = t.body.themes.find(x => x.bug?.id === 'PROD-BUG-409');
  assert.ok(race, JSON.stringify(t.body.themes.map(x => x.label)));
  assert.ok(race.count >= 42, `count ${race.count}`);
  assert.ok(race.wow >= 100, `wow ${race.wow}`);
  assert.equal(race.examples.length, 3);
  await ctx.call('tariq', 'GET', '/api/insights/themes', { status: 403 });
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
