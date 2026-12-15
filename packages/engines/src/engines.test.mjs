// Unit tests for the engines with the deterministic fallback embedder (no model download needed).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHashEmbedder, cosine } from './embedder.mjs';
import { classifyIntent, ruleScores, activeTaxonomy } from './intent.mjs';
import { resolveContact } from './resolver.mjs';
import { themes, cTfIdf, digest, suggestBug } from './insights.mjs';
import { INTENT_EXAMPLES, LINK_PAIRS } from './fixtures/labelled.mjs';

const embedder = createHashEmbedder();
const NOW = '2026-12-17T08:00:00.000Z';
const daysAgo = d => new Date(new Date(NOW).getTime() - d * 86_400_000).toISOString();

test('intent: labelled examples classify correctly, and the method is reported', async () => {
  const wrong = [];
  for (const [text, expected] of INTENT_EXAMPLES) {
    if (!activeTaxonomy()[expected]) continue;
    const r = await classifyIntent(text, { embedder });
    assert.ok(['RULE', 'PROTOTYPE', 'HYBRID'].includes(r.method));
    assert.ok(r.confidence > 0 && r.confidence <= 1);
    if (r.code !== expected) wrong.push(`${text} -> ${r.code} (${r.method})`);
  }
  assert.ok(wrong.length <= 1, `misclassified:\n${wrong.join('\n')}`);
});

test('intent: a bare keyword alone is not decisive', () => {
  const s = ruleScores('refund');
  assert.ok(!s['REFUND::STATUS'] || s['REFUND::STATUS'].score < 3);
});

test('intent: rule-decided results carry two-level codes and alternatives', async () => {
  const r = await classifyIntent('Refund status please, the refund is still pending since last week', { embedder });
  assert.equal(r.code, 'REFUND::STATUS');
  assert.equal(r.family, 'REFUND');
  assert.match(r.code, /^[A-Z_]+::[A-Z_]+$/);
});

test('link bands: same-request pairs score above the suggest band, different requests below auto', async () => {
  for (const [a, b, same, semantic] of LINK_PAIRS) {
    if (semantic && embedder.name !== 'fastembed') continue;
    const [va, vb] = await embedder.embed([a, b]);
    const s = cosine(va, vb);
    if (same) assert.ok(s >= embedder.bands.suggest, `${s.toFixed(2)} too low for: ${a} / ${b}`);
    else assert.ok(s < embedder.bands.auto, `${s.toFixed(2)} too high for: ${a} / ${b}`);
  }
});

const prior = (id, agencyId, bookingRef, title, intentCode, ageDays, bookingCaseId = `${agencyId}:${bookingRef}`) =>
  ({ id, agencyId, bookingRef, bookingCaseId, title, description: '', intentCode, createdAt: daysAgo(ageDays) });

test('resolver: OCR-damaged reference links exactly within the same agency', async () => {
  const candidates = [prior(77417, 'DXB', 'TBOH-77419', 'Refund pending', 'REFUND::STATUS', 3),
    prior(77418, 'DXB', 'TBOH-77419', 'Refund pending again', 'REFUND::STATUS', 1)];
  const r = await resolveContact({ agencyId: 'DXB', bookingRef: 'TBOH-774I9', title: 'Third contact', createdAt: NOW }, candidates, { embedder });
  assert.equal(r.linkType, 'EXACT_REF');
  assert.equal(r.bookingRef, 'TBOH-77419');
  assert.deepEqual(r.linkedTicketIds, [77417, 77418]);
  assert.equal(r.provisional, false);
});

test('resolver: OCR cleanup only touches the numeric part of a TBOH reference', async () => {
  const r = await resolveContact({ agencyId: 'DXB', bookingRef: 'BOOKING-OIl', title: 'x', createdAt: NOW }, [], { embedder });
  assert.equal(r.bookingRef, null);
  assert.equal(r.linkType, 'NEW');
});

test('resolver: identical references across agencies never link', async () => {
  const candidates = [prior(90001, 'LON', 'TBOH-77419', 'Refund pending for cancelled booking', 'REFUND::STATUS', 1)];
  const r = await resolveContact({ agencyId: 'DXB', bookingRef: 'TBOH-77419', title: 'Refund pending for cancelled booking', createdAt: NOW }, candidates, { embedder });
  assert.equal(r.linkType, 'NEW');
  assert.deepEqual(r.linkedTicketIds, []);
  assert.deepEqual(r.suggestions, []);
});

test('resolver: similar contact without a reference links provisionally inside 14 days, same intent family', async () => {
  const candidates = [prior(500, 'DXB', 'TBOH-55501', 'Refund still not received for the cancelled Dubai booking', 'REFUND::STATUS', 2)];
  const r = await resolveContact({ agencyId: 'DXB', title: 'Refund still not received for the cancelled Dubai booking, following up', intentCode: 'REFUND::STATUS', createdAt: NOW }, candidates, { embedder });
  assert.equal(r.linkType, 'AUTO_SIMILAR');
  assert.equal(r.provisional, true);
  assert.equal(r.bookingRef, 'TBOH-55501');
  assert.deepEqual(r.linkedTicketIds, [500]);
});

test('resolver: outside the 14-day window or a different intent family, no auto-link', async () => {
  const old = [prior(501, 'DXB', 'TBOH-55502', 'Refund still not received for the cancelled Dubai booking', 'REFUND::STATUS', 20)];
  const r1 = await resolveContact({ agencyId: 'DXB', title: 'Refund still not received for the cancelled Dubai booking', createdAt: NOW }, old, { embedder });
  assert.equal(r1.linkType, 'NEW');
  const other = [prior(502, 'DXB', 'TBOH-55503', 'Refund still not received for the cancelled Dubai booking', 'REFUND::STATUS', 1)];
  const r2 = await resolveContact({ agencyId: 'DXB', title: 'Refund still not received for the cancelled Dubai booking', intentCode: 'AMENDMENT::DATE_CHANGE', createdAt: NOW }, other, { embedder });
  assert.equal(r2.linkType, 'NEW');
  assert.equal(r2.suggestions[0]?.ticketId, 502, 'still offered as a suggestion');
});

test('resolver: a contact naming a different reference is never auto-linked by similarity', async () => {
  const candidates = [prior(503, 'DXB', 'TBOH-55504', 'Refund still not received for the cancelled Dubai booking', 'REFUND::STATUS', 1)];
  const r = await resolveContact({ agencyId: 'DXB', bookingRef: 'TBOH-60000', title: 'Refund still not received for the cancelled Dubai booking', createdAt: NOW }, candidates, { embedder });
  assert.equal(r.linkType, 'NEW');
  assert.equal(r.bookingRef, 'TBOH-60000');
});

test('c-TF-IDF: distinctive terms rank first per class', () => {
  const [a, b] = cTfIdf([
    ['xml hold released early', 'xml hold race lcd', 'xml lcd hold mismatch'],
    ['refund pending credit', 'refund not credited', 'refund pending again'],
  ]);
  assert.ok(['xml', 'hold', 'lcd'].some(t => a[0].term.includes(t)));
  assert.ok(b[0].term.includes('refund') || b[0].term.includes('pending'));
});

test('themes: this week grouped with examples, week-over-week trend and bug link', async () => {
  const xml = i => ({ id: 1000 + i, title: 'Hotelbeds XML LCD hold released early', description: 'XML hold race, LCD mismatch on the voucher', intentCode: 'TECH_ISSUE::XML_SYNC', createdAt: daysAgo(i % 6 + 0.1) });
  const refund = i => ({ id: 2000 + i, title: 'Refund pending for cancelled booking', description: 'Refund not credited yet, please update', intentCode: 'REFUND::STATUS', createdAt: daysAgo(i % 6 + 0.1) });
  const last = i => ({ ...xml(i), id: 3000 + i, createdAt: daysAgo(8 + (i % 5)) });
  const tickets = [...Array.from({ length: 14 }, (_, i) => xml(i)), ...Array.from({ length: 6 }, (_, i) => refund(i)), ...Array.from({ length: 5 }, (_, i) => last(i))];
  const r = await themes(tickets, { now: NOW, embedder });
  assert.equal(r.total, 20);
  const top = r.themes[0];
  assert.equal(top.intent, 'TECH_ISSUE::XML_SYNC');
  assert.equal(top.count, 14);
  assert.equal(top.lastWeek, 5);
  assert.equal(top.wow, 180);
  assert.equal(top.trend, 'UP');
  assert.equal(top.examples.length, 3);
  assert.equal(top.bug?.id, 'PROD-BUG-409');
  assert.ok(r.themes.some(t => t.intent === 'REFUND::STATUS' && t.trend === 'NEW'));
});

test('themes: empty week returns an empty list, not an error', async () => {
  const r = await themes([], { now: NOW, embedder });
  assert.deepEqual(r.themes, []);
});

test('bug link needs at least two signature words', () => {
  assert.equal(suggestBug(['refund']), null);
  assert.equal(suggestBug(['xml hold', 'lcd'])?.id, 'PROD-BUG-409');
});

test('digest: three bullets covering history, state and next step', () => {
  const ticket = { id: 77419, bookingRef: 'TBOH-77419', intentCode: 'REFUND::STATUS', status: 'OPEN', financePending: true,
    sla: { state: 'AT_RISK', slackMinutes: 180 }, assignee: { name: 'Tariq Al-Amin' } };
  const linked = [
    { id: 77417, title: 'Refund pending', intentCode: 'REFUND::STATUS', status: 'RESOLVED', createdAt: daysAgo(3) },
    { id: 77418, title: 'Refund pending again', intentCode: 'REFUND::STATUS', status: 'RESOLVED', createdAt: daysAgo(1) },
  ];
  const envelopes = [{ kind: 'SUPPLIER', participants: [{ email: 'reservations@jumeirah-dubai.ae', role: 'TO' }], messages: [{ at: daysAgo(0.5) }] }];
  const d = digest(ticket, linked, envelopes);
  assert.equal(d.length, 3);
  assert.match(d[0], /Contact #3 on TBOH-77419: 2 earlier/);
  assert.match(d[1], /AT-RISK with 3h slack; waiting on Finance; 1 side conversation with reservations@jumeirah-dubai.ae/);
  assert.match(d[2], /^Next: Repeat contact at risk/);
});

test('digest: first contact', () => {
  const d = digest({ id: 1, bookingRef: 'TBOH-1234', intentCode: 'TECH_ISSUE::PORTAL_ERROR', status: 'NEW', sla: { state: 'HEALTHY', slackMinutes: 2000 } });
  assert.match(d[0], /^First contact on TBOH-1234/);
  assert.match(d[2], /bug/);
});
