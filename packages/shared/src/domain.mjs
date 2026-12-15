// Pure domain rules from the G14 deck. No I/O, so the API and the web app compute the same numbers.
import { TIER_RANK } from './enums.mjs';

const MIN = 60_000;

/** Reserve minutes taken off the clock (deck: H_priority, H_dependency). */
export const PRIORITY_RESERVE_MIN = Object.freeze({ URGENT: 120, HIGH: 60, NORMAL: 0, LOW: 0 });
export const DEPENDENCY_RESERVE_MIN = 120; // Finance or DMC pending
export const AT_RISK_MAX_MIN = 240; // slack <= 4h is at risk
export const BREACH_MAX_MIN = 30; // slack <= 0.5h is breached
export const REPEAT_RISK_COUNT = 3;

/**
 * Backward-pass slack in minutes:
 * (min(LCD, check-in) - now) - holiday reserve - dependency reserve - priority reserve.
 */
export function slackMinutes({ now, lcd, checkIn, priority = 'NORMAL', financePending = false,
  dmcPending = false, holidayMinutes = 0 }) {
  const deadlines = [lcd, checkIn].filter(Boolean).map(d => new Date(d).getTime());
  if (!deadlines.length) return null;
  const deadline = Math.min(...deadlines);
  const remaining = Math.floor((deadline - new Date(now).getTime()) / MIN);
  const dependency = financePending || dmcPending ? DEPENDENCY_RESERVE_MIN : 0;
  return remaining - holidayMinutes - dependency - (PRIORITY_RESERVE_MIN[priority] ?? 0);
}

/** SLA band: HEALTHY above 4h, AT_RISK from 0.5h to 4h or on a 3rd repeat contact, BREACHED at 0.5h or less. */
export function slaState(slack, repeatCount = 1) {
  if (slack == null) return repeatCount >= REPEAT_RISK_COUNT ? 'AT_RISK' : 'HEALTHY';
  if (slack <= BREACH_MAX_MIN) return 'BREACHED';
  if (slack <= AT_RISK_MAX_MIN || repeatCount >= REPEAT_RISK_COUNT) return 'AT_RISK';
  return 'HEALTHY';
}

/** Q-score = 100 / max(0.5, slack hours) + 25 x (4 - tier rank) + 15 x repeats. Higher is served first. */
export function qscore({ slack, tier = 'BRONZE', repeatCount = 1 }) {
  const hours = slack == null ? 72 : slack / 60;
  const urgency = 100 / Math.max(0.5, hours);
  const tierPart = 25 * (4 - (TIER_RANK[tier] ?? 4));
  return Math.round((urgency + tierPart + 15 * repeatCount) * 10) / 10;
}

// Booking references look like TBOH-77419. OCR cleanup runs only on the numeric part of that format.
const TBOH_PATTERN = /\bT\s?B\s?O\s?H\s?[-_ ]?\s?([0-9OoIl|]{4,9})\b/i;
const OCR_DIGITS = { O: '0', o: '0', I: '1', l: '1', '|': '1' };

/** Returns the canonical TBOH-<digits> reference found in text, or null. */
export function normalizeBookingRef(text) {
  if (!text) return null;
  const match = String(text).match(TBOH_PATTERN);
  if (!match) return null;
  const digits = match[1].replace(/[OoIl|]/g, ch => OCR_DIGITS[ch]);
  return /^\d+$/.test(digits) ? `TBOH-${digits}` : null;
}

/** Provisional similarity bands for linking a contact with no clean reference (deck: 0.82 auto, 0.65 suggest). */
export const LINK_AUTO_MIN = 0.82;
export const LINK_SUGGEST_MIN = 0.65;
export const LINK_WINDOW_DAYS = 14;
