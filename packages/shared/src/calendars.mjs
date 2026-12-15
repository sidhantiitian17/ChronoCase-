// Regional calendars for the slack formula's H_holiday term (deck: ME Fri/Sat, Eid, EU bank holidays).
// A closed day is a weekend day or a listed holiday in the region's local time. Every minute of the
// window [now, deadline] that falls on a closed local day is reserved, because the supplier desk is offline.
// Islamic holiday dates follow moon sighting, so they are marked provisional.

const DAY = 86_400_000;
const MIN = 60_000;

export const CALENDARS = Object.freeze({
  MEA: {
    name: 'Middle East (Gulf)',
    offsetMinutes: 240, // UTC+4
    weekendDays: [5, 6], // Friday, Saturday
    holidays: [
      { date: '2026-12-02', name: 'UAE National Day' },
      { date: '2026-12-03', name: 'UAE National Day holiday' },
      { date: '2027-03-10', name: 'Eid al-Fitr', provisional: true },
      { date: '2027-03-11', name: 'Eid al-Fitr holiday', provisional: true },
      { date: '2027-05-16', name: 'Eid al-Adha', provisional: true },
      { date: '2027-05-17', name: 'Eid al-Adha holiday', provisional: true },
    ],
  },
  EU: {
    name: 'Europe',
    offsetMinutes: 60, // CET
    weekendDays: [0, 6], // Sunday, Saturday
    holidays: [
      { date: '2026-12-25', name: 'Christmas Day' },
      { date: '2026-12-26', name: 'Boxing Day / St Stephen' },
      { date: '2027-01-01', name: "New Year's Day" },
    ],
  },
});

/** Local calendar date (YYYY-MM-DD) and weekday for a UTC millisecond instant. */
function localDay(ms, offsetMinutes) {
  const local = new Date(ms + offsetMinutes * MIN);
  return { iso: local.toISOString().slice(0, 10), weekday: local.getUTCDay(), startMs: Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - offsetMinutes * MIN };
}

/** Closed reason for the local day containing `ms`, or null when the desk is open. */
export function closedReason(ms, calendar) {
  const day = localDay(ms, calendar.offsetMinutes);
  const holiday = calendar.holidays.find(h => h.date === day.iso);
  if (holiday) return holiday.name;
  if (calendar.weekendDays.includes(day.weekday)) return 'Weekend';
  return null;
}

/**
 * Minutes of [now, deadline] that fall on closed days, with the closures that caused them.
 * Extra closures (e.g. a simulated desk outage) can be passed as [{ start, end, name }].
 */
export function holidayReserve({ now, deadline, calendar, extraClosures = [] }) {
  if (!calendar || !deadline) return { minutes: 0, closures: [] };
  const from = new Date(now).getTime();
  const to = new Date(deadline).getTime();
  if (!(to > from)) return { minutes: 0, closures: [] };
  const closures = [];
  let cursor = localDay(from, calendar.offsetMinutes).startMs;
  while (cursor < to) {
    const next = cursor + DAY;
    const reason = closedReason(cursor, calendar);
    if (reason) {
      const start = Math.max(cursor, from), end = Math.min(next, to);
      if (end > start) closures.push({ name: reason, start: new Date(start).toISOString(), end: new Date(end).toISOString(), minutes: Math.floor((end - start) / MIN) });
    }
    cursor = next;
  }
  for (const c of extraClosures) {
    const start = Math.max(new Date(c.start).getTime(), from), end = Math.min(new Date(c.end).getTime(), to);
    if (end > start) closures.push({ name: c.name, start: new Date(start).toISOString(), end: new Date(end).toISOString(), minutes: Math.floor((end - start) / MIN) });
  }
  // Overlapping closures must not be counted twice: merge intervals before summing.
  const spans = closures.map(c => [new Date(c.start).getTime(), new Date(c.end).getTime()]).sort((a, b) => a[0] - b[0]);
  let minutes = 0, curStart = null, curEnd = null;
  for (const [s, e] of spans) {
    if (curEnd == null || s > curEnd) { if (curEnd != null) minutes += Math.floor((curEnd - curStart) / MIN); curStart = s; curEnd = e; }
    else curEnd = Math.max(curEnd, e);
  }
  if (curEnd != null) minutes += Math.floor((curEnd - curStart) / MIN);
  return { minutes, closures };
}
