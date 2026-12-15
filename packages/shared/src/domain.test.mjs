import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slackMinutes, slaState, qscore, normalizeBookingRef } from './domain.mjs';

test('A+D fixture: 08:00 now, 13:00 LCD, Finance pending gives 180 min and AT_RISK', () => {
  const slack = slackMinutes({ now: '2026-12-17T08:00:00Z', lcd: '2026-12-17T13:00:00Z',
    checkIn: '2026-12-18T14:00:00Z', priority: 'NORMAL', financePending: true });
  assert.equal(slack, 180);
  assert.equal(slaState(slack, 1), 'AT_RISK');
});

test('SLA bands and repeat rule', () => {
  assert.equal(slaState(241, 1), 'HEALTHY');
  assert.equal(slaState(240, 1), 'AT_RISK');
  assert.equal(slaState(31, 1), 'AT_RISK');
  assert.equal(slaState(30, 1), 'BREACHED');
  assert.equal(slaState(-5, 1), 'BREACHED');
  assert.equal(slaState(600, 3), 'AT_RISK');
});

test('priority reserve uses the earlier of LCD and check-in', () => {
  assert.equal(slackMinutes({ now: '2026-12-17T08:00:00Z', lcd: '2026-12-17T20:00:00Z',
    checkIn: '2026-12-17T12:00:00Z', priority: 'URGENT' }), 120);
});

test('Q-score rewards urgency, tier and repeats', () => {
  assert.equal(qscore({ slack: 180, tier: 'PLATINUM', repeatCount: 3 }), 153.3);
  assert.ok(qscore({ slack: 20, tier: 'BRONZE' }) > qscore({ slack: 600, tier: 'BRONZE' }));
});

test('booking reference OCR cleanup only touches the numeric part', () => {
  assert.equal(normalizeBookingRef('Refund for TBOH-774I9 please'), 'TBOH-77419');
  assert.equal(normalizeBookingRef('tboh 88O1l'), 'TBOH-88011');
  assert.equal(normalizeBookingRef('TB0H-77419'), null);
  assert.equal(normalizeBookingRef('no reference here'), null);
});
