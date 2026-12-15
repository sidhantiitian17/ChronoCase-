// Entity resolver: binds a new contact to a BookingCase (deck: 3-stage zero-ticket coalescing).
//   (a) TBOH regex with OCR cleanup (O->0, I/l->1) on the numeric part of a known booking format only.
//   (b) Embedding similarity against the same agency's tickets from the last 14 days:
//       >= auto band links provisionally, suggest band offers a suggestion, below that starts a new case.
//   (c) Intent agreement: a similarity auto-link needs the same intent family, otherwise it drops to a
//       suggestion, so a refund chase never silently merges into an amendment.
// Invariant: candidates come only from the caller's agency. Identical references across agencies never link.
import { normalizeBookingRef, LINK_WINDOW_DAYS } from '@chronocase/shared';
import { cosine, getEmbedder } from './embedder.mjs';
import { familyOf } from './intent.mjs';

const DAY_MS = 86_400_000;

/** Text used for similarity: title and description, booking reference kept as a token. */
export const contactText = t => `${t.title || ''}. ${t.description || ''}`.trim();

/**
 * Pure resolution step.
 * @param {object} contact { agencyId, bookingRef?, title, description, intentCode?, createdAt }
 * @param {Array} candidates prior tickets: { id, agencyId, bookingRef, bookingCaseId, title, description, intentCode, createdAt, embedding? }
 * @returns {{ bookingRef: string|null, linkType: 'EXACT_REF'|'AUTO_SIMILAR'|'NEW', bookingCaseId: string|null,
 *            provisional: boolean, score: number|null, linkedTicketIds: number[], suggestions: Array, backend: string|null }}
 */
export async function resolveContact(contact, candidates, { embedder, now } = {}) {
  const at = new Date(contact.createdAt || now || Date.now()).getTime();
  const sameAgency = candidates.filter(c => c.agencyId === contact.agencyId);
  const ref = normalizeBookingRef(contact.bookingRef) || normalizeBookingRef(`${contact.title} ${contact.description}`);

  // (a) exact reference within the same agency, any age.
  if (ref) {
    const exact = sameAgency.filter(c => normalizeBookingRef(c.bookingRef) === ref);
    if (exact.length) {
      return {
        bookingRef: ref,
        linkType: 'EXACT_REF',
        bookingCaseId: exact[0].bookingCaseId ?? null,
        provisional: false,
        score: 1,
        linkedTicketIds: exact.map(c => c.id).sort((a, b) => a - b),
        suggestions: [],
        backend: null,
      };
    }
  }

  // (b) similarity within the same agency and window. Tickets already on this reference were handled above.
  const windowStart = at - LINK_WINDOW_DAYS * DAY_MS;
  const pool = sameAgency.filter(c => {
    const t = new Date(c.createdAt).getTime();
    return t >= windowStart && t <= at;
  });
  if (!pool.length) return newCase(ref);

  const emb = embedder || await getEmbedder();
  const missing = pool.filter(c => !c.embedding);
  if (missing.length) {
    const vecs = await emb.embed(missing.map(contactText));
    missing.forEach((c, i) => { c.embedding = vecs[i]; });
  }
  const [vec] = await emb.embed([contactText(contact)]);
  const scored = pool
    .map(c => ({ c, score: cosine(vec, c.embedding) }))
    .filter(s => s.score >= emb.bands.suggest)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return { ...newCase(ref), backend: emb.name };

  const best = scored[0];
  const intentAgrees = !contact.intentCode || !best.c.intentCode || familyOf(contact.intentCode) === familyOf(best.c.intentCode);
  // A contact that names a different booking reference is a different booking: suggest, never auto-link.
  const refConflict = ref && best.c.bookingRef && normalizeBookingRef(best.c.bookingRef) !== ref;
  const suggestions = scored.slice(0, 3).map(s => ({
    ticketId: s.c.id,
    bookingCaseId: s.c.bookingCaseId ?? null,
    bookingRef: s.c.bookingRef ?? null,
    title: s.c.title,
    score: round(s.score),
  }));

  if (best.score >= emb.bands.auto && intentAgrees && !refConflict) {
    const sameCase = scored.filter(s => s.score >= emb.bands.auto && s.c.bookingCaseId === best.c.bookingCaseId);
    return {
      bookingRef: ref || best.c.bookingRef || null,
      linkType: 'AUTO_SIMILAR',
      bookingCaseId: best.c.bookingCaseId ?? null,
      provisional: true,
      score: round(best.score),
      linkedTicketIds: sameCase.map(s => s.c.id).sort((a, b) => a - b),
      suggestions: suggestions.slice(1),
      backend: emb.name,
    };
  }
  return { ...newCase(ref), suggestions, backend: emb.name };
}

function newCase(ref) {
  return { bookingRef: ref, linkType: 'NEW', bookingCaseId: null, provisional: false, score: null,
    linkedTicketIds: [], suggestions: [], backend: null };
}

const round = n => Math.round(n * 1000) / 1000;
