// Repeatable timing run for the queue views, Insights and the uncapped export against a running API.
//
//   node scripts/perf.mjs [--base http://127.0.0.1:4000] [--runs 20] [--json perf.json]
//
// Prepare the data first: apps/api seed, then packages/engines `npm run seed:55k` (55,010 tickets).
// Read-only: it signs in as the demo agent and lead and only issues GET requests. It reports median and
// p95 wall-clock time per request as seen by this client (network + server + JSON), not server-only time.
import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
const BASE = (args.base ?? process.env.API_URL ?? 'http://127.0.0.1:4000').replace(/\/$/, '');
const RUNS = Math.max(3, Number(args.runs ?? 20));
const EXPORT_RUNS = Math.max(1, Math.min(RUNS, Number(args['export-runs'] ?? 5)));

async function login(email) {
  const res = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) });
  if (!res.ok) throw new Error(`Sign-in as ${email} failed with ${res.status}. Is the API running at ${BASE} and seeded?`);
  return (await res.json()).token;
}

const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];

async function time(label, token, path, runs, consume = r => r.arrayBuffer()) {
  const samples = [];
  let info = '';
  await fetch(`${BASE}${path}`, { headers: { authorization: `Bearer ${token}` } }).then(consume); // warm-up
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    const res = await fetch(`${BASE}${path}`, { headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`${label}: ${res.status} on ${path}`);
    info = await consume(res);
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  return { label, path, runs, medianMs: +quantile(samples, 0.5).toFixed(1), p95Ms: +quantile(samples, 0.95).toFixed(1), info };
}

const listInfo = async res => { const body = await res.json(); return `${body.items?.length ?? body.tickets?.length ?? '?'} rows of ${body.total ?? '?'}`; };
const csvInfo = async res => {
  let rows = 0, bytes = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    for (const b of value) if (b === 10) rows++;
  }
  return `${rows - 1} data rows, ${(bytes / 1e6).toFixed(1)} MB`;
};

const agent = await login('tariq.agent@tbo.com');
const lead = await login('vikram.lead@tbo.com');

const results = [];
for (const view of ['triage', 'mine', 'queue', 'escalations', 'all']) {
  results.push(await time(`view=${view}, first page of 50`, agent, `/api/tickets?view=${view}&limit=50`, RUNS, listInfo));
}
results.push(await time('view=all, page at offset 50,000', agent, '/api/tickets?view=all&limit=50&offset=50000', RUNS, listInfo));
results.push(await time('region queue MEA', agent, '/api/tickets?view=all&region=MEA&limit=50', RUNS, listInfo));
results.push(await time('intent filter REFUND', agent, '/api/tickets?view=all&intent=REFUND&limit=50', RUNS, listInfo));
results.push(await time('linked-case view TBOH-77419', agent, '/api/tickets?view=all&bookingRef=TBOH-77419', RUNS, listInfo));
results.push(await time('largest page (500 rows)', agent, '/api/tickets?view=all&limit=500', RUNS, listInfo));
results.push(await time('Insights themes (lead)', lead, '/api/insights/themes', RUNS, async r => `${(await r.json()).themes?.length ?? '?'} themes`));
results.push(await time('full CSV export (lead, streamed)', lead, '/api/export/tickets.csv', EXPORT_RUNS, csvInfo));

const width = Math.max(...results.map(r => r.label.length));
console.log(`ChronoCase perf against ${BASE}, ${new Date().toISOString()}`);
console.log(`${'request'.padEnd(width)}  median ms  p95 ms  runs  result`);
for (const r of results) console.log(`${r.label.padEnd(width)}  ${String(r.medianMs).padStart(9)}  ${String(r.p95Ms).padStart(6)}  ${String(r.runs).padStart(4)}  ${r.info}`);
if (args.json) writeFileSync(args.json, JSON.stringify({ base: BASE, at: new Date().toISOString(), results }, null, 2));
