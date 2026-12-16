// Insight loop (deck: "FastEmbed + c-TF-IDF themes -> bug IDs" and "3-bullet case digest").
//
// themes(): this week's tickets are grouped by intent, then split into embedding clusters (greedy
// centroid clustering). Each cluster is labelled with its top c-TF-IDF terms (class-based TF-IDF, the
// BERTopic weighting: tf within the cluster x log(1 + avg words per cluster / term frequency across
// clusters)). Last week's tickets are assigned to the nearest cluster centroid for the week-over-week
// trend. A cluster whose terms match a known bug signature gets a suggested bug link.
// digest(): three deterministic bullets from a ticket's linked history: what happened before, where it
// stands now, and the next step. No paid model, no human stitching.
import { centroid, cosine, getEmbedder, tokenize } from './embedder.mjs';
import { familyOf, TAXONOMY } from './intent.mjs';
import { contactText } from './resolver.mjs';

const DAY_MS = 86_400_000;

/** Unigrams plus adjacent bigrams, the vocabulary for c-TF-IDF. */
export function terms(text) {
  const tokens = tokenize(text).filter(t => t !== 'tbohref');
  const out = [...tokens];
  for (let i = 1; i < tokens.length; i++) out.push(`${tokens[i - 1]} ${tokens[i]}`);
  return out;
}

/**
 * Class-based TF-IDF. classes: array of arrays of documents (strings).
 * Returns per class an array of { term, weight } sorted by weight.
 */
export function cTfIdf(classes, { top = 8 } = {}) {
  const tfs = classes.map(docs => {
    const tf = new Map();
    for (const d of docs) for (const t of terms(d)) tf.set(t, (tf.get(t) || 0) + 1);
    return tf;
  });
  const total = new Map();
  let words = 0;
  for (const tf of tfs) for (const [t, n] of tf) { total.set(t, (total.get(t) || 0) + n); words += n; }
  const avg = words / Math.max(1, classes.length);
  return tfs.map(tf => {
    const size = [...tf.values()].reduce((a, b) => a + b, 0) || 1;
    return [...tf]
      .filter(([, n]) => n >= 2) // a theme term must recur inside the cluster
      .map(([t, n]) => ({ term: t, weight: (n / size) * Math.log(1 + avg / total.get(t)) * (t.includes(' ') ? 1.3 : 1) }))
      .sort((a, b) => b.weight - a.weight)
      .slice(0, top);
  });
}

/** Greedy centroid clustering inside one intent group. */
export function clusterVectors(items, threshold) {
  const clusters = [];
  for (const item of items) {
    let best = null;
    let bestScore = -1;
    for (const c of clusters) {
      const s = cosine(item.vec, c.centroid);
      if (s > bestScore) { bestScore = s; best = c; }
    }
    if (best && bestScore >= threshold) {
      best.members.push(item);
      best.centroid = centroid(best.members.map(m => m.vec));
    } else {
      clusters.push({ members: [item], centroid: item.vec });
    }
  }
  return clusters;
}

/** Known bugs the insight loop can point a theme to (config, like the ZEN rule files). */
export const DEFAULT_BUGS = [
  { id: 'PROD-BUG-409', title: 'Hotelbeds XML LCD hold race releases holds early', signature: ['xml', 'lcd', 'hold', 'hotelbeds', 'released', 'race'] },
  { id: 'PROD-BUG-412', title: 'Voucher PDF download fails on the agency portal', signature: ['voucher', 'download', 'portal', 'error', 'pdf'] },
  { id: 'PROD-BUG-415', title: 'Refund ledger not posting credit notes after supplier confirmation', signature: ['refund', 'credit', 'note', 'credited', 'ledger', 'pending'] },
];

export function suggestBug(themeTerms, bugs = DEFAULT_BUGS) {
  const words = new Set(themeTerms.flatMap(t => t.split(' ')));
  let best = null;
  for (const bug of bugs) {
    const hits = bug.signature.filter(s => words.has(s)).length;
    const score = hits / bug.signature.length;
    if (hits >= 2 && score >= 0.34 && (!best || score > best.score)) best = { id: bug.id, title: bug.title, score: Math.round(score * 100) / 100 };
  }
  return best;
}

/**
 * Warm the default 14-day report window before the semantic backend takes live
 * traffic. This is bounded independently of the underlying dataset. It never
 * drops records from the report, so a larger window can still compute misses.
 */
export async function warmRecentThemeVectors(prisma, now, embedder) {
  const end = new Date(Math.floor(new Date(now).getTime() / 60_000) * 60_000);
  const rows = await prisma.ticket.findMany({
    where: { createdAt: { gt: new Date(end.getTime() - 14 * DAY_MS), lte: end } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 4096,
    select: { title: true, description: true },
  });
  if (rows.length) await embedder.embed(rows.map(contactText));
  return rows.length;
}

/**
 * Top themes for the week ending at `now`.
 * tickets: { id, title, description, intentCode, createdAt, agencyId?, bookingRef?, status? }
 * Returns { weekStart, weekEnd, backend, total, themes: [{ key, label, intent, terms, count, lastWeek, wow, trend, examples, bug }] }
 */
export async function themes(tickets, { now = new Date(), embedder, limit = 8, examples = 3, bugs = DEFAULT_BUGS } = {}) {
  const emb = embedder || await getEmbedder();
  const end = new Date(now).getTime();
  const weekStart = end - 7 * DAY_MS;
  const prevStart = end - 14 * DAY_MS;
  const inRange = (t, a, b) => { const x = new Date(t.createdAt).getTime(); return x > a && x <= b; };
  const thisWeek = tickets.filter(t => inRange(t, weekStart, end));
  const lastWeek = tickets.filter(t => inRange(t, prevStart, weekStart));
  if (!thisWeek.length) return { weekStart: iso(weekStart), weekEnd: iso(end), backend: emb.name, total: 0, themes: [] };

  const vecs = await emb.embed([...thisWeek, ...lastWeek].map(contactText));
  const items = thisWeek.map((t, i) => ({ t, vec: vecs[i] }));
  const prevItems = lastWeek.map((t, i) => ({ t, vec: vecs[thisWeek.length + i] }));

  // Group by intent, then cluster by meaning inside each group.
  const threshold = emb.bands.suggest;
  const groups = new Map();
  for (const it of items) {
    const k = it.t.intentCode || 'UNCLASSIFIED';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(it);
  }
  let clusters = [];
  for (const [intent, members] of groups) {
    for (const c of clusterVectors(members, threshold)) clusters.push({ ...c, intent });
  }
  // Tiny clusters fold back into their intent's largest cluster so the list shows themes, not noise.
  clusters = foldSmall(clusters, 2);

  const weights = cTfIdf(clusters.map(c => c.members.map(m => contactText(m.t))));
  const prevCounts = new Array(clusters.length).fill(0);
  for (const p of prevItems) {
    let bi = -1;
    let bs = -1;
    clusters.forEach((c, i) => {
      if (p.t.intentCode && c.intent !== p.t.intentCode) return;
      const s = cosine(p.vec, c.centroid);
      if (s > bs) { bs = s; bi = i; }
    });
    if (bi >= 0 && bs >= threshold) prevCounts[bi]++;
  }

  const out = clusters.map((c, i) => {
    const top = weights[i].slice(0, 5).map(w => w.term);
    const count = c.members.length;
    const prev = prevCounts[i];
    const wow = prev === 0 ? null : Math.round(((count - prev) / prev) * 100);
    const sample = c.members
      .map(m => ({ m, s: cosine(m.vec, c.centroid) }))
      .sort((a, b) => b.s - a.s)
      .slice(0, examples)
      .map(({ m }) => ({ id: m.t.id, title: m.t.title, bookingRef: m.t.bookingRef ?? null, createdAt: m.t.createdAt }));
    const subtype = TAXONOMY[c.intent]?.label || c.intent;
    return {
      key: `${c.intent}#${top.slice(0, 2).join('+').replace(/\s+/g, '_') || i}`,
      label: top.length ? `${subtype}: ${top.slice(0, 3).join(', ')}` : subtype,
      intent: c.intent,
      family: familyOf(c.intent),
      terms: top,
      count,
      lastWeek: prev,
      wow,
      trend: wow == null ? (count > 0 ? 'NEW' : 'FLAT') : wow >= 25 ? 'UP' : wow <= -25 ? 'DOWN' : 'FLAT',
      examples: sample,
      bug: suggestBug(top, bugs),
    };
  }).sort((a, b) => b.count - a.count || (b.wow ?? 0) - (a.wow ?? 0)).slice(0, limit);

  return { weekStart: iso(weekStart), weekEnd: iso(end), backend: emb.name, total: thisWeek.length, themes: out };
}

function foldSmall(clusters, min) {
  const byIntent = new Map();
  for (const c of clusters) {
    if (!byIntent.has(c.intent)) byIntent.set(c.intent, []);
    byIntent.get(c.intent).push(c);
  }
  const out = [];
  for (const list of byIntent.values()) {
    list.sort((a, b) => b.members.length - a.members.length);
    const [head, ...rest] = list;
    for (const c of rest) {
      if (c.members.length < min) {
        head.members.push(...c.members);
      } else out.push(c);
    }
    head.centroid = centroid(head.members.map(m => m.vec));
    out.push(head);
  }
  return out;
}

const iso = ms => new Date(ms).toISOString();

const fmtDate = d => new Date(d).toISOString().slice(0, 10);
const hours = m => (m == null ? null : Math.round((m / 60) * 10) / 10);

/**
 * Three-bullet digest of a ticket's linked history.
 * ticket: { id, bookingRef, intentCode, status, sla: { state, slackMinutes }, financePending, dmcPending, assignee }
 * linked: prior tickets on the same BookingCase: { id, title, intentCode, status, createdAt }
 * envelopes: [{ kind, participants: [{ email, role }], messages: [{ at }] }]
 */
export function digest(ticket, linked = [], envelopes = []) {
  const prior = [...linked].filter(l => l.id !== ticket.id).sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  const sub = c => TAXONOMY[c]?.label?.toLowerCase() || String(c || 'unclassified').toLowerCase();

  let history;
  if (!prior.length) {
    history = `First contact on ${ticket.bookingRef || 'this booking'}; no earlier tickets from this agency.`;
  } else {
    const intents = [...new Set(prior.map(p => p.intentCode))];
    const same = prior.filter(p => familyOf(p.intentCode) === familyOf(ticket.intentCode)).length;
    const open = prior.filter(p => !['RESOLVED', 'CLOSED'].includes(p.status)).length;
    history = `Contact #${prior.length + 1} on ${ticket.bookingRef || 'this booking'}: ${prior.length} earlier `
      + `(${fmtDate(prior[0].createdAt)} to ${fmtDate(prior[prior.length - 1].createdAt)}), `
      + `${same} about the same ${familyOf(ticket.intentCode).toLowerCase() || 'issue'}`
      + `${intents.length > 1 ? `, also ${intents.filter(i => familyOf(i) !== familyOf(ticket.intentCode)).map(sub).join(', ') || 'related asks'}` : ''}`
      + `${open ? `; ${open} still open` : '; all earlier ones closed without settling it'}.`;
  }

  const parts = [];
  const slack = hours(ticket.sla?.slackMinutes);
  if (ticket.sla?.state) parts.push(`SLA ${ticket.sla.state.replace('_', '-')}${slack != null ? ` with ${slack}h slack` : ''}`);
  const waits = [ticket.financePending && 'Finance', ticket.dmcPending && 'DMC/supplier'].filter(Boolean);
  if (waits.length) parts.push(`waiting on ${waits.join(' and ')}`);
  const live = envelopes.filter(e => e.messages?.length);
  if (live.length) {
    const lastAt = live.flatMap(e => e.messages.map(m => new Date(m.at).getTime())).sort((a, b) => b - a)[0];
    const people = [...new Set(live.flatMap(e => e.participants.filter(p => p.role === 'TO').map(p => p.email)))];
    parts.push(`${live.length} side conversation${live.length > 1 ? 's' : ''} with ${people.join(', ') || 'external parties'} (last message ${fmtDate(lastAt)})`);
  }
  parts.push(ticket.assignee ? `owned by ${ticket.assignee.name}` : 'unassigned');
  const now = `Now: ${ticket.status || 'OPEN'}, ${parts.join('; ')}.`;

  let next;
  const family = familyOf(ticket.intentCode);
  if (ticket.sla?.state === 'BREACHED' && ticket.status !== 'ESCALATED') next = 'Escalate to the Escalation Manager now; the deadline buffer is used up.';
  else if (ticket.sla?.state === 'AT_RISK' && prior.length >= 2) next = 'Repeat contact at risk: give the agency one consolidated answer and escalate if the blocker is not cleared within the slack.';
  else if (ticket.financePending) next = 'Chase Finance sign-off, then confirm the outcome to the agency on this ticket only.';
  else if (family === 'REFUND') next = 'Confirm refund status with the supplier and reply once to all linked contacts.';
  else if (family === 'AMENDMENT') next = 'Confirm availability and the new terms with the supplier before replying.';
  else if (family === 'VOUCHER_CHECKIN') next = 'Call the property with the voucher details; the guest may be on site.';
  else if (family === 'TECH_ISSUE') next = 'Attach to the matching bug or raise one, and give the agency a workaround.';
  else next = 'Classify the intent, then route to the right queue.';

  return [history, now, `Next: ${next}`];
}
