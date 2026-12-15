import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CALENDARS, holidayReserve, closedReason } from './index.mjs';

test('Gulf weekend is Friday and Saturday in UTC+4', () => {
  // 2026-12-17 is a Thursday. 20:00Z Thursday is already Friday 00:00 in Dubai.
  assert.equal(closedReason(Date.parse('2026-12-17T19:59:00Z'), CALENDARS.MEA), null);
  assert.equal(closedReason(Date.parse('2026-12-17T20:00:00Z'), CALENDARS.MEA), 'Weekend');
  assert.equal(closedReason(Date.parse('2026-12-17T20:00:00Z'), CALENDARS.EU), null);
});

test('a window inside one working day reserves nothing (A+D fixture)', () => {
  const r = holidayReserve({ now: '2026-12-17T08:00:00Z', deadline: '2026-12-17T13:00:00Z', calendar: CALENDARS.MEA });
  assert.equal(r.minutes, 0);
});

test('the deck example: 8h of a Dubai Friday inside the window is reserved', () => {
  // Thursday 12:00Z -> Friday 04:00Z: Friday in Dubai starts 20:00Z Thursday, so 8h are closed.
  const r = holidayReserve({ now: '2026-12-17T12:00:00Z', deadline: '2026-12-18T04:00:00Z', calendar: CALENDARS.MEA });
  assert.equal(r.minutes, 480);
  assert.equal(r.closures[0].name, 'Weekend');
});

test('EU bank holidays and overlapping extra closures are counted once', () => {
  const r = holidayReserve({ now: '2026-12-24T12:00:00Z', deadline: '2026-12-25T23:00:00Z', calendar: CALENDARS.EU,
    extraClosures: [{ name: 'Desk outage', start: '2026-12-25T10:00:00Z', end: '2026-12-26T10:00:00Z' }] });
  // Christmas runs 2026-12-24T23:00Z..2026-12-25T23:00Z (CET); the outage inside it adds nothing.
  assert.equal(r.minutes, 24 * 60);
  assert.ok(r.closures.some(c => c.name === 'Christmas Day'));
});
