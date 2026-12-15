// Two-level intent (FAMILY::SUBTYPE): rules first, then embedding prototypes, with manual override
// handled by the API (POST /api/tickets/:id/intent sets source OVERRIDE).
//
// Not keyword-only: rules are weighted phrase patterns that need travel context (a refund word plus a
// penalty word, a date word plus a change verb), and anything the rules do not settle goes to the
// nearest labelled prototype in embedding space. The result always says which method decided it.
import { INTENTS } from '@chronocase/shared';
import { cosine, getEmbedder } from './embedder.mjs';

/**
 * Taxonomy. Each subtype has weighted rule patterns and prototype sentences. Only codes that the
 * shared contract lists in INTENTS are used, so the engine never returns a code the API rejects.
 */
export const TAXONOMY = {
  'REFUND::STATUS': {
    label: 'Refund status or delay',
    rules: [
      [/\brefund\b.{0,40}\b(status|update|when|delay|delayed|pending|not (yet )?(received|credited|processed)|still waiting)\b/i, 3],
      [/\b(where|status) (is|of) (my|the|our) refund\b/i, 3],
      [/\brefund\b/i, 1],
      [/\b(credit note|money back|reimburse)/i, 1],
    ],
    prototypes: [
      'Where is the refund for this cancelled booking, it has not been credited yet',
      'Refund still pending after cancellation, please share the status',
      'Customer is chasing the refund, it is delayed beyond the promised date',
      'Third follow up on the same refund, nothing received in our account',
      'Please confirm when the cancellation refund will be processed',
    ],
  },
  'REFUND::PARTIAL': {
    label: 'Partial refund dispute',
    rules: [
      [/\b(partial|part|only|short|less)\b.{0,30}\brefund/i, 3],
      [/\brefund(ed)?\b.{0,40}\b(short|less than|deducted|deduction|wrong amount|mismatch)\b/i, 3],
    ],
    prototypes: [
      'We received only a partial refund, the amount is less than expected',
      'Refund amount is wrong, a deduction was applied that we did not agree',
      'Only half of the booking value was refunded, please check the calculation',
    ],
  },
  'REFUND::SUPPLIER_PENALTY_WAIVER': {
    label: 'Supplier penalty waiver',
    rules: [
      [/\b(waive|waiver|waived)\b.{0,40}\b(penalty|cancellation (fee|charge)|charges?)\b/i, 4],
      [/\b(penalty|cancellation (fee|charge))\b.{0,40}\b(waive|waiver|waived|exception|goodwill)\b/i, 4],
      [/\b(non[- ]?refundable|penalty zone|inside (the )?lcd|after (the )?lcd)\b/i, 2],
      [/\b(medical|visa (denied|rejected)|death|bereavement|force majeure)\b/i, 1],
    ],
    prototypes: [
      'Please ask the hotel to waive the cancellation penalty, the guest has a medical emergency',
      'Booking is inside the LCD and non refundable, request supplier penalty waiver as goodwill',
      'Visa was rejected, can the supplier waive the cancellation charges',
      'Request refund without penalty, supplier agreed to make an exception',
    ],
  },
  'AMENDMENT::DATE_CHANGE': {
    label: 'Date change',
    rules: [
      [/\b(change|amend|modify|shift|move|extend|postpone|prepone)\b.{0,40}\b(date|dates|check[- ]?in|check[- ]?out|stay|nights?)\b/i, 3],
      [/\b(new|revised) (dates?|check[- ]?in)\b/i, 2],
      [/\b(extra|additional) nights?\b/i, 2],
    ],
    prototypes: [
      'Please change the check-in date of this booking to next week',
      'Guest wants to extend the stay by two nights, amend the booking',
      'Postpone the reservation dates, same hotel and room type',
      'Move the stay to new dates due to flight reschedule',
    ],
  },
  'AMENDMENT::NAME_CHANGE': {
    label: 'Guest name change',
    rules: [
      [/\b(change|correct|update|amend|replace)\b.{0,30}\b(guest|lead|passenger|pax)?\s?names?\b/i, 3],
      [/\b(spelling|typo|misspelt|misspelled)\b.{0,30}\bname\b/i, 3],
    ],
    prototypes: [
      'Please correct the guest name on the voucher, there is a spelling mistake',
      'Replace the lead guest name, a different traveller will check in',
      'Update passenger name as per passport',
    ],
  },
  'AMENDMENT::SPECIAL_REQUEST': {
    label: 'Special request',
    rules: [
      [/\b(special request|early check[- ]?in|late check[- ]?out|airport (transfer|pickup)|extra bed|baby cot|connecting rooms?|honeymoon|wheelchair|high floor|sea view)\b/i, 3],
    ],
    prototypes: [
      'Guest requests early check-in and a sea view room',
      'Please arrange an extra bed and a baby cot for the family',
      'Need connecting rooms and airport pickup for the group',
    ],
  },
  'VOUCHER_CHECKIN::NOT_FOUND': {
    label: 'Booking not found at hotel',
    rules: [
      [/\b(booking|reservation|voucher)\b.{0,40}\b(not found|not (showing|visible|available)|no record|cannot find|can't find|missing)\b/i, 4],
      [/\bhotel\b.{0,30}\b(has no|doesn't have|does not have)\b.{0,20}\b(booking|reservation)\b/i, 4],
    ],
    prototypes: [
      'Hotel says they have no record of this booking, guest is at the front desk',
      'Reservation not found in the hotel system, voucher is valid',
      'Front desk cannot find the booking under the guest name',
    ],
  },
  'VOUCHER_CHECKIN::CHECKIN_DENIED': {
    label: 'Check-in denied',
    rules: [
      [/\b(check[- ]?in|entry)\b.{0,30}\b(denied|refused|rejected|not allowed)\b/i, 4],
      [/\b(denied|refused)\b.{0,30}\bcheck[- ]?in\b/i, 4],
      [/\b(overbook(ed|ing)?|walked|relocated)\b/i, 2],
      [/\bguest (is )?(stranded|waiting at (the )?(hotel|lobby|reception))\b/i, 2],
    ],
    prototypes: [
      'Guest was denied check-in at the hotel and is stranded in the lobby',
      'Hotel is overbooked and refusing to check the guest in',
      'Front desk refused check-in, asking for extra payment',
    ],
  },
  'TECH_ISSUE::XML_SYNC': {
    label: 'XML / inventory sync',
    rules: [
      [/\b(xml|api|inventory|allotment|rate|availability)\b.{0,40}\b(sync|mismatch|not updat(ed|ing)|stale|wrong|error|timeout|race)\b/i, 3],
      [/\b(hotelbeds|supplier api|channel manager)\b/i, 1],
      [/\b(lcd|hold)\b.{0,30}\b(race|expired early|released|mismatch)\b/i, 3],
    ],
    prototypes: [
      'Hotelbeds XML returned a different LCD than the voucher, the hold was released early',
      'Inventory sync issue, rates in the portal do not match the supplier',
      'Availability shows rooms but the supplier API returns sold out',
      'The XML booking response timed out but the booking was created at the supplier',
    ],
  },
  'TECH_ISSUE::PORTAL_ERROR': {
    label: 'Portal error',
    rules: [
      [/\b(portal|website|site|login|page|screen|dashboard)\b.{0,40}\b(error|down|crash|not loading|blank|500|404|bug|broken|stuck)\b/i, 3],
      [/\b(unable|cannot|can't) (to )?(log ?in|login|download|open|access)\b/i, 2],
    ],
    prototypes: [
      'The B2B portal shows an error when downloading the voucher',
      'Unable to log in to the agency portal, page keeps loading',
      'Booking page crashes with a 500 error',
    ],
  },
};

/** Subtypes the shared contract allows right now. */
export function activeTaxonomy() {
  const allowed = new Set(INTENTS);
  return Object.fromEntries(Object.entries(TAXONOMY).filter(([code]) => allowed.has(code)));
}

export const familyOf = code => String(code || '').split('::')[0];

/** Stage 1: weighted rule patterns. Returns scores per code. */
export function ruleScores(text, taxonomy = activeTaxonomy()) {
  const scores = {};
  for (const [code, def] of Object.entries(taxonomy)) {
    let score = 0;
    const hits = [];
    for (const [pattern, weight] of def.rules) {
      if (pattern.test(text)) { score += weight; hits.push(pattern.source.slice(0, 60)); }
    }
    if (score > 0) scores[code] = { score, hits };
  }
  return scores;
}

const RULE_DECISIVE = 3; // a rule score of 3+ that beats the runner-up by 2+ settles it without embeddings
const RULE_MARGIN = 2;

let protoCache = null;
async function prototypeIndex(embedder, taxonomy) {
  const key = `${embedder.name}:${Object.keys(taxonomy).join(',')}`;
  if (protoCache?.key === key) return protoCache.index;
  const entries = Object.entries(taxonomy).flatMap(([code, def]) => def.prototypes.map(text => ({ code, text })));
  const vectors = await embedder.embed(entries.map(e => e.text));
  const index = entries.map((e, i) => ({ ...e, vec: vectors[i] }));
  protoCache = { key, index };
  return index;
}

function softmax(values, temperature) {
  const max = Math.max(...values);
  const exps = values.map(v => Math.exp((v - max) / temperature));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map(e => e / sum);
}

/**
 * Classify free text into a two-level intent.
 * Returns { code, family, confidence, method: 'RULE'|'PROTOTYPE'|'HYBRID', alternatives, explanation }.
 */
export async function classifyIntent(text, { embedder } = {}) {
  const taxonomy = activeTaxonomy();
  const codes = Object.keys(taxonomy);
  const rules = ruleScores(text, taxonomy);
  const ranked = Object.entries(rules).sort((a, b) => b[1].score - a[1].score);
  const [top, second] = ranked;

  if (top && top[1].score >= RULE_DECISIVE && (!second || top[1].score - second[1].score >= RULE_MARGIN)) {
    const confidence = Math.min(0.97, 0.72 + 0.05 * top[1].score);
    return {
      code: top[0],
      family: familyOf(top[0]),
      confidence: round(confidence),
      method: 'RULE',
      alternatives: ranked.slice(1, 3).map(([code, r]) => ({ code, score: r.score })),
      explanation: `rule match (${top[1].hits.length} pattern${top[1].hits.length > 1 ? 's' : ''}, score ${top[1].score})`,
    };
  }

  const emb = embedder || await getEmbedder();
  const index = await prototypeIndex(emb, taxonomy);
  const [vec] = await emb.embed([text]);
  const best = Object.fromEntries(codes.map(c => [c, -1]));
  for (const p of index) best[p.code] = Math.max(best[p.code], cosine(vec, p.vec));
  // Rules that fired but did not settle it still count, as a bounded bonus on the similarity.
  const combined = codes.map(c => best[c] + Math.min(0.15, 0.04 * (rules[c]?.score || 0)));
  const probs = softmax(combined, 0.05);
  const order = codes.map((c, i) => ({ code: c, p: probs[i], sim: best[c] })).sort((a, b) => b.p - a.p);
  const winner = order[0];
  return {
    code: winner.code,
    family: familyOf(winner.code),
    confidence: round(winner.p),
    method: ranked.length ? 'HYBRID' : 'PROTOTYPE',
    alternatives: order.slice(1, 3).map(o => ({ code: o.code, confidence: round(o.p) })),
    explanation: `nearest prototype (cosine ${winner.sim.toFixed(2)}, ${emb.name})${ranked.length ? ' with rule bonus' : ''}`,
  };
}

const round = n => Math.round(n * 100) / 100;

/** Test hook. */
export function resetIntentCache() { protoCache = null; }
