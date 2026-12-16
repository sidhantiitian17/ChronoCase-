// Bulk seed: 55,000 synthetic tickets on top of the demo seed, to prove the uncapped export and to give
// Insights a real week-over-week signal. Loads with COPY FROM STDIN, so it takes seconds, not minutes.
//
//   DATABASE_URL=... node packages/engines/scripts/seed-55k.mjs [--org tbo] [--count 55000] [--now 2026-12-17T08:00:00Z]
//
// Run apps/api's seed first (organisations, agencies and users come from it). Bulk rows belong to one
// organisation (--org, by slug, default 'tbo'): only that org's agencies and agents are used, so bulk
// tickets never mix tenants. Bulk rows use ids from 200001 and are replaced on every run, so the demo seed
// and its next ticket id (77419) are never touched. The bulk range holds one org at a time: seeding a
// different org refuses rather than deleting another tenant's rows. Everything is synthetic.
// Team queues come from the tenant's own data: each untriaged-or-later ticket is routed with the org's
// routing table (Organization.routingRules, the same ZEN table the API uses) on { agentsOnShift, region,
// priority }, and a queue the org does not have falls back to TRIAGE, exactly as the API does.
import pg from 'pg';
import copyStreams from 'pg-copy-streams';
import { Readable } from 'node:stream';
import { createRequire } from 'node:module';
import { pipeline } from 'node:stream/promises';
import { FIXTURE, slackMinutes, slaState, qscore } from '@chronocase/shared';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
const COUNT = Number(args.count ?? 55_000);
const ORG = args.org ?? 'tbo';
const NOW = new Date(args.now ?? process.env.CLOCK_NOW ?? FIXTURE.now);
const FIRST_ID = 200_001;
const DAY = 86_400_000;

// Deterministic PRNG so every run produces the same data.
let seed = 0x2f6e2b1;
const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return ((seed >>> 0) % 1_000_000) / 1_000_000; };
const pick = list => list[Math.floor(rnd() * list.length)];

const HOTELS = ['Jumeirah Beach Hotel', 'Atlantis The Palm', 'Rove Downtown', 'Hilton Riyadh', 'Shangri-La Doha', 'The Savoy London',
  'Hotel Arts Barcelona', 'Marriott Jeddah', 'Address Sky View', 'Radisson Blu Muscat', 'Ibis Paris Gare', 'Novotel Bahrain'];
const CITIES = ['Dubai', 'Riyadh', 'Doha', 'London', 'Barcelona', 'Jeddah', 'Muscat', 'Paris', 'Manama'];

// Templates per intent: [title, description]. {h} hotel, {c} city.
const TEMPLATES = {
  'REFUND::STATUS': [
    ['Refund pending for cancelled {c} booking', 'Booking at {h} was cancelled inside policy. Refund still not credited, please update status.'],
    ['Where is the refund for {h}', 'Agency is chasing the refund for the cancelled stay. It has been pending for over a week.'],
    ['Refund delay follow up', 'Second reminder on the {h} refund, the credit note has not posted to our account.'],
  ],
  'REFUND::PARTIAL': [
    ['Partial refund received for {h}', 'Only part of the amount was refunded; a deduction was applied that the policy does not allow.'],
    ['Refund amount mismatch {c}', 'Refund credited is less than expected for the cancelled {h} booking.'],
  ],
  'AMENDMENT::DATE_CHANGE': [
    ['Change check-in date at {h}', 'Guest flight moved, please amend the stay dates at {h} in {c}.'],
    ['Extend stay by two nights {c}', 'Guest wants extra nights at {h}, same room type.'],
  ],
  'AMENDMENT::NAME_CHANGE': [
    ['Correct guest name on voucher', 'Spelling of the lead guest name does not match the passport, please update for {h}.'],
  ],
  'VOUCHER_CHECKIN::NOT_FOUND': [
    ['Hotel cannot find booking at {h}', 'Guest at the front desk in {c}, hotel has no record of the reservation.'],
  ],
  'VOUCHER_CHECKIN::CHECKIN_DENIED': [
    ['Check-in denied at {h}', 'Hotel is overbooked and refused check-in, guest waiting in the lobby in {c}.'],
  ],
  'TECH_ISSUE::XML_SYNC': [
    ['Rates not syncing for {h}', 'Supplier XML rates do not match the portal for {c} properties, inventory sync issue.'],
  ],
  'TECH_ISSUE::PORTAL_ERROR': [
    ['Portal error downloading voucher', 'The agency portal shows an error page when downloading the voucher for {h}.'],
  ],
};
// The deck's insight example: Hotelbeds XML LCD hold race, 42 this week vs 15 last week (+180%).
const XML_RACE = [
  ['Hotelbeds XML LCD hold released early', 'Hotelbeds XML returned a different LCD and the hold on {h} was released before payment. Hold race.'],
  ['LCD mismatch, hold released by supplier XML', 'XML LCD differs from voucher; hold released early at {h}, {c}. Looks like the hold race again.'],
];
const fill = s => s.replaceAll('{h}', pick(HOTELS)).replaceAll('{c}', pick(CITIES));

const INTENT_MIX = [
  ['REFUND::STATUS', 0.30], ['REFUND::PARTIAL', 0.08], ['AMENDMENT::DATE_CHANGE', 0.2], ['AMENDMENT::NAME_CHANGE', 0.07],
  ['VOUCHER_CHECKIN::NOT_FOUND', 0.1], ['VOUCHER_CHECKIN::CHECKIN_DENIED', 0.07], ['TECH_ISSUE::XML_SYNC', 0.1], ['TECH_ISSUE::PORTAL_ERROR', 0.08],
];
function pickIntent() {
  let r = rnd();
  for (const [code, w] of INTENT_MIX) { if ((r -= w) <= 0) return code; }
  return INTENT_MIX[0][0];
}

const csv = v => {
  if (v == null) return '';
  const s = v instanceof Date ? v.toISOString() : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};
const row = values => `${values.map(csv).join(',')}\n`;

async function copyRows(client, sql, rows) {
  await pipeline(Readable.from(rows, { objectMode: false }), client.query(copyStreams.from(sql)));
}

const isOnShift = (a, hour) => a.shiftStart != null && a.shiftEnd != null && a.shiftStart <= hour && hour < a.shiftEnd;

/** Load the API's ZEN engine (bulk seeding runs after apps/api is installed, so it resolves from there). */
async function loadZen() {
  try { return await import('@gorules/zen-engine'); } catch {}
  const require = createRequire(new URL('../../../apps/api/package.json', import.meta.url));
  return import(require.resolve('@gorules/zen-engine'));
}

/**
 * Precompute the org's routing for every (region, UTC hour, priority): a few hundred evaluations, so the
 * 55K loop stays synchronous. Returns route(region, hour, priority) -> queue code that exists for the org.
 */
export async function tenantRouter(client, organizationId, agencies, agents) {
  const { rows: [org] } = await client.query('SELECT "routingRules" FROM "Organization" WHERE id = $1', [organizationId]);
  const { rows: queueRows } = await client.query('SELECT code FROM "Queue" WHERE "organizationId" = $1', [organizationId]);
  const queues = new Set(queueRows.map(q => q.code));
  const table = new Map();
  if (org?.routingRules) {
    const { ZenEngine } = await loadZen();
    const engine = new ZenEngine();
    try {
      const decision = engine.createDecision(Buffer.from(JSON.stringify(org.routingRules)));
      for (const region of new Set(agencies.map(a => a.region))) {
        const regional = agents.filter(a => a.region === region);
        for (let hour = 0; hour < 24; hour++) {
          const agentsOnShift = regional.filter(a => isOnShift(a, hour)).length;
          for (const priority of ['LOW', 'NORMAL', 'HIGH', 'URGENT']) {
            const { result } = await decision.evaluate({ agentsOnShift, region, priority });
            table.set(`${region}|${hour}|${priority}`, result?.queue && queues.has(result.queue) ? result.queue : 'TRIAGE');
          }
        }
      }
    } finally { engine.dispose?.(); }
  }
  return (region, hour, priority) => table.get(`${region}|${hour}|${priority}`) ?? 'TRIAGE';
}

export async function seedBulk({ connectionString = process.env.DATABASE_URL, org = ORG, count = COUNT, now = NOW, log = console.log } = {}) {
  const client = new pg.Client({ connectionString });
  await client.connect();
  const started = Date.now();
  try {
    const { rows: [organization] } = await client.query('SELECT id FROM "Organization" WHERE slug = $1', [org]);
    if (!organization) throw new Error(`No organisation with slug '${org}': run the apps/api seed first, or pass --org <slug>`);
    const { rows: agencies } = await client.query('SELECT id, code, region, tier FROM "Agency" WHERE "organizationId" = $1 ORDER BY code', [organization.id]);
    if (!agencies.length) throw new Error(`Organisation '${org}' has no agencies: run the apps/api seed first`);
    const { rows: agents } = await client.query(`SELECT id, region, "shiftStart", "shiftEnd" FROM "User" WHERE role = 'AGENT' AND "organizationId" = $1`, [organization.id]);
    const route = await tenantRouter(client, organization.id, agencies, agents);
    const { rows: [foreign] } = await client.query(
      `SELECT COUNT(*)::int AS n FROM "BookingCase" bc JOIN "Agency" a ON a.id = bc."agencyId"
        WHERE bc.id LIKE 'bulk_%' AND a."organizationId" <> $1`, [organization.id]);
    if (foreign.n) throw new Error(`The bulk range already holds ${foreign.n} booking cases of another organisation; refusing to replace them`);

    await client.query('BEGIN');
    await client.query(`DELETE FROM "CaseEvent" WHERE "ticketId" >= $1`, [FIRST_ID]);
    await client.query(`DELETE FROM "Ticket" WHERE id >= $1`, [FIRST_ID]);
    await client.query(`DELETE FROM "BookingCase" WHERE id LIKE 'bulk_%'`);

    // Booking cases: about 1.4 tickets per case, so repeat contacts exist across the bulk data too.
    const caseCount = Math.ceil(count / 1.4);
    const cases = [];
    for (let i = 0; i < caseCount; i++) {
      const agency = agencies[i % agencies.length];
      cases.push({ id: `bulk_${i}`, agency, ref: `TBOH-${String(300000 + i)}` });
    }

    const tickets = [];
    const caseTickets = new Map();
    const themeWindow = [
      ...Array.from({ length: 42 }, () => ({ days: rnd() * 7, race: true })),
      ...Array.from({ length: 15 }, () => ({ days: 7 + rnd() * 7, race: true })),
    ];
    for (let n = 0; n < count; n++) {
      const special = themeWindow[n];
      const ageDays = special ? special.days : 0.05 + Math.pow(rnd(), 0.8) * 365;
      const createdAt = new Date(now.getTime() - ageDays * DAY);
      const bc = cases[Math.floor(rnd() * cases.length)];
      const intent = special ? 'TECH_ISSUE::XML_SYNC' : pickIntent();
      const [title, description] = (special ? pick(XML_RACE) : pick(TEMPLATES[intent])).map(fill);
      const priority = rnd() < 0.08 ? 'URGENT' : rnd() < 0.25 ? 'HIGH' : rnd() < 0.9 ? 'NORMAL' : 'LOW';
      // Older tickets are closed; the last two weeks hold the live queue.
      const status = ageDays > 14 ? (rnd() < 0.85 ? 'CLOSED' : 'RESOLVED') : pick(['NEW', 'OPEN', 'OPEN', 'PENDING', 'RESOLVED']);
      const regionAgents = agents.filter(a => a.region === bc.agency.region);
      const queue = status === 'NEW' ? 'TRIAGE' : route(bc.agency.region, createdAt.getUTCHours(), priority);
      // Always draw the agent so the PRNG sequence (and so the rest of the data) does not depend on routing.
      const drawn = status === 'NEW' || !regionAgents.length ? null : pick(regionAgents).id;
      const assignee = queue === 'TRIAGE' ? null : drawn;
      const lcd = new Date(createdAt.getTime() + (1 + rnd() * 10) * DAY);
      const checkIn = new Date(lcd.getTime() + (1 + rnd() * 5) * DAY);
      const repeat = (caseTickets.get(bc.id) ?? 0) + 1;
      caseTickets.set(bc.id, repeat);
      const slack = ['RESOLVED', 'CLOSED'].includes(status) ? null : slackMinutes({ now, lcd, checkIn, priority });
      tickets.push({
        id: FIRST_ID + n, bc, title, description, status, priority, queue, assignee, intent,
        confidence: Math.round((0.6 + rnd() * 0.39) * 100) / 100, slack, sla: slaState(slack, repeat),
        q: qscore({ slack, tier: bc.agency.tier, repeatCount: repeat }), createdAt, lcd, checkIn,
      });
    }

    const usedCases = cases.filter(c => caseTickets.has(c.id));
    const firstOf = new Map();
    for (const t of tickets) if (!firstOf.has(t.bc.id) || t.createdAt < firstOf.get(t.bc.id).createdAt) firstOf.set(t.bc.id, t);
    await copyRows(client, 'COPY "BookingCase" (id, "agencyId", "bookingRef", "checkIn", lcd, "repeatCount", "createdAt") FROM STDIN WITH (FORMAT csv)',
      (function* () {
        for (const c of usedCases) {
          const first = firstOf.get(c.id);
          yield row([c.id, c.agency.id, c.ref, first.checkIn, first.lcd, caseTickets.get(c.id), first.createdAt]);
        }
      })());

    await copyRows(client, `COPY "Ticket" (id, "bookingCaseId", "agencyId", title, description, status, priority, queue, "assigneeId",
        intent, "intentSource", "intentConfidence", "slaState", "slackMinutes", qscore, "routingRuleId", "routingAuditReason",
        "createdAt", "updatedAt") FROM STDIN WITH (FORMAT csv)`,
      (function* () {
        for (const t of tickets) {
          yield row([t.id, t.bc.id, t.bc.agency.id, t.title, t.description, t.status, t.priority, t.queue, t.assignee,
            t.intent, 'SUGGESTED', t.confidence, t.sla, t.slack, t.q, 'R-BULK', 'Bulk-loaded synthetic history', t.createdAt, t.createdAt]);
        }
      })());

    // One CREATED timeline event per bulk ticket keeps the append-only ledger complete.
    await copyRows(client, `COPY "CaseEvent" (id, "bookingCaseId", "ticketId", type, visibility, message, payload, "createdAt") FROM STDIN WITH (FORMAT csv)`,
      (function* () {
        for (const t of tickets) yield row([`bulkev_${t.id}`, t.bc.id, t.id, 'CREATED', 'PUBLIC', 'Bulk-loaded synthetic ticket', '{"bulk":true}', t.createdAt]);
      })());

    // The Ticket id sequence is left where the API seed put it, so the demo's next new contact still gets
    // id 77419. Live creation stays below the bulk range unless more than 120K tickets are created.
    await client.query('COMMIT');
    // A bulk COPY leaves the planner's statistics stale until autovacuum runs, and the first queries then
    // pick sequential scans (linked-case view about 110 ms instead of about 6). Refresh them now.
    await client.query('ANALYZE');
    const { rows: [{ n }] } = await client.query('SELECT COUNT(*)::int AS n FROM "Ticket"');
    log(`Seeded ${count} bulk tickets for org '${org}' on ${usedCases.length} booking cases in ${Date.now() - started} ms; ${n} tickets in total.`);
    return { inserted: count, cases: usedCases.length, total: n };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  seedBulk().catch(err => { console.error(err.message); process.exit(1); });
}
