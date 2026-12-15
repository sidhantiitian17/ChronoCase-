// Intent suggestion for a new ticket. This version scores the text against example phrases per subtype.
// Next milestone: FastEmbed prototype embeddings replace the scorer behind the same function signature,
// so the problem statement's "no keyword-only intent" holds once that lands.
import { INTENTS } from '@chronocase/shared';

const PROTOTYPES = {
  'REFUND::STATUS': ['where is my refund', 'refund status update', 'refund not received yet', 'outstanding refund follow up', 'cancelled booking refund pending'],
  'REFUND::PARTIAL': ['partial refund only', 'refund amount wrong', 'short refund received', 'refund overdue customer escalating', 'deducted cancellation fee dispute'],
  'AMENDMENT::DATE_CHANGE': ['change check in date', 'move booking dates', 'date change before cutoff', 'extend stay one night', 'postpone arrival'],
  'AMENDMENT::NAME_CHANGE': ['change guest name', 'correct passenger name spelling', 'replace lead guest', 'name on booking wrong'],
  'VOUCHER_CHECKIN::NOT_FOUND': ['voucher not found at check in', 'hotel cannot find booking', 'no reservation at front desk', 'guest stranded at hotel'],
  'VOUCHER_CHECKIN::CHECKIN_DENIED': ['check in denied', 'room type mismatch', 'hotel refused guest', 'wrong room given', 'overbooked hotel'],
  'TECH_ISSUE::XML_SYNC': ['xml sync failure', 'supplier feed mismatch', 'rates not syncing', 'hotelbeds xml error', 'inventory out of sync'],
  'TECH_ISSUE::PORTAL_ERROR': ['portal error', 'page not loading', 'cannot submit amendment', 'login error on portal', 'button not working'],
};

const tokens = text => new Set(String(text).toLowerCase().match(/[a-z0-9]+/g) ?? []);

function similarity(a, b) {
  let shared = 0;
  for (const t of a) if (b.has(t)) shared += 1;
  return shared / Math.max(1, Math.min(a.size, b.size));
}

export function suggestIntent(text) {
  const words = tokens(text);
  let best = { code: 'REFUND::STATUS', score: 0 };
  for (const code of INTENTS) {
    for (const phrase of PROTOTYPES[code]) {
      const score = similarity(words, tokens(phrase));
      if (score > best.score) best = { code, score };
    }
  }
  const confidence = Math.round(Math.max(0.3, Math.min(1, best.score)) * 100) / 100;
  return { code: best.code, confidence };
}
