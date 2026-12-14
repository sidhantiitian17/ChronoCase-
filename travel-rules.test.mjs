import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assess, selectAgent } from './travel-rules.mjs';

const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;
const T0 = 1_700_000_000_000;

function makeInput(overrides = {}) {
  return {
    agency: 'AG-1',
    booking: 'BK-100',
    history: [],
    now: T0,
    lcd: T0 + 10 * HOUR_MS,
    checkin: T0 + 12 * HOUR_MS,
    blackouts: [],
    priority: 'NORMAL',
    dependencyHours: 0,
    status: 'OPEN',
    ...overrides,
  };
}

function makeAgent(overrides = {}) {
  return {
    id: 'agent-a',
    region: 'EU',
    available: true,
    start: 8,
    end: 18,
    load: 1,
    capacity: 4,
    skills: ['AIR'],
    ...overrides,
  };
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      deepFreeze(value[key]);
    }
  }
  return value;
}

describe('assess', () => {
  describe('contacts counting and deduplication', () => {
    it('counts the current new touch when history is empty', () => {
      const result = assess(makeInput({ history: [] }));
      assert.equal(result.contacts, 1);
    });

    it('counts only exact agency and booking matches and ignores foreign agencies and other bookings', () => {
      const result = assess(
        makeInput({
          agency: 'AG-1',
          booking: 'BK-100',
          history: [
            { agency: 'AG-1', booking: 'BK-100', id: 'c-1' },
            { agency: 'AG-2', booking: 'BK-100', id: 'c-2' },
            { agency: 'ag-1', booking: 'BK-100', id: 'c-3' },
            { agency: 'AG-1', booking: 'bk-100', id: 'c-4' },
            { agency: 'AG-1', booking: 'BK-101', id: 'c-5' },
          ],
        }),
      );
      assert.equal(result.contacts, 2);
    });

    it('deduplicates repeated history IDs for matching agency+booking and includes the new touch', () => {
      const result = assess(
        makeInput({
          history: [
            { agency: 'AG-1', booking: 'BK-100', id: 'c-1' },
            { agency: 'AG-1', booking: 'BK-100', id: 'c-1' },
            { agency: 'AG-1', booking: 'BK-100', id: 'c-2' },
            { agency: 'AG-1', booking: 'BK-100', id: 'c-2' },
            { agency: 'AG-9', booking: 'BK-100', id: 'c-3' },
          ],
        }),
      );
      assert.equal(result.contacts, 3);
      assert.equal(result.risk, 'AT_RISK');
    });
  });

  describe('slack calculation, deadlines, blackouts, and deductions', () => {
    it('uses the earlier of lcd and checkin as deadline', () => {
      const earlierLcd = assess(
        makeInput({
          now: T0,
          lcd: T0 + 5 * HOUR_MS,
          checkin: T0 + 9 * HOUR_MS,
        }),
      );
      assert.equal(earlierLcd.slack, 5);

      const earlierCheckin = assess(
        makeInput({
          now: T0,
          lcd: T0 + 9 * HOUR_MS,
          checkin: T0 + 6 * HOUR_MS,
        }),
      );
      assert.equal(earlierCheckin.slack, 6);

      const equalDeadlines = assess(
        makeInput({
          now: T0,
          lcd: T0 + 7 * HOUR_MS,
          checkin: T0 + 7 * HOUR_MS,
        }),
      );
      assert.equal(equalDeadlines.slack, 7);
    });

    it('subtracts priority buffers (URGENT 2h, HIGH 1h, NORMAL 0h) and nonnegative dependencyHours', () => {
      const urgent = assess(
        makeInput({
          lcd: T0 + 8 * HOUR_MS,
          checkin: T0 + 10 * HOUR_MS,
          priority: 'URGENT',
          dependencyHours: 1.25,
        }),
      );
      assert.equal(urgent.slack, 4.75);

      const high = assess(
        makeInput({
          lcd: T0 + 8 * HOUR_MS,
          checkin: T0 + 10 * HOUR_MS,
          priority: 'HIGH',
          dependencyHours: 0.5,
        }),
      );
      assert.equal(high.slack, 6.5);

      const normal = assess(
        makeInput({
          lcd: T0 + 8 * HOUR_MS,
          checkin: T0 + 10 * HOUR_MS,
          priority: 'NORMAL',
          dependencyHours: 0,
        }),
      );
      assert.equal(normal.slack, 8);
    });

    it('merges overlapping, nested, and unsorted blackouts and clips to the remaining window', () => {
      const result = assess(
        makeInput({
          now: T0,
          lcd: T0 + 10 * HOUR_MS,
          checkin: T0 + 12 * HOUR_MS,
          blackouts: [
            [T0 - 3 * HOUR_MS, T0 - 1 * HOUR_MS],
            [T0 - 1 * HOUR_MS, T0 + 1 * HOUR_MS],
            [T0 + 4 * HOUR_MS, T0 + 6 * HOUR_MS],
            [T0 + 3 * HOUR_MS, T0 + 5 * HOUR_MS],
            [T0 + 3.5 * HOUR_MS, T0 + 4.5 * HOUR_MS],
            [T0 + 9 * HOUR_MS, T0 + 14 * HOUR_MS],
            [T0 + 11 * HOUR_MS, T0 + 13 * HOUR_MS],
          ],
          priority: 'HIGH',
          dependencyHours: 0.5,
        }),
      );
      // Remaining window overlaps: [0, 1h] = 1h, [3h, 6h] = 3h, [9h, 10h] = 1h -> union 5h
      // 10 - 5 - 1 (HIGH) - 0.5 (dep) = 3.5
      assert.equal(result.slack, 3.5);
      assert.equal(result.risk, 'AT_RISK');
    });

    it('does not count blackout overlap when deadline is at or before now', () => {
      const past = assess(
        makeInput({
          now: T0 + 5 * HOUR_MS,
          lcd: T0 + 3 * HOUR_MS,
          checkin: T0 + 6 * HOUR_MS,
          blackouts: [[T0, T0 + 10 * HOUR_MS]],
          priority: 'NORMAL',
          dependencyHours: 0,
        }),
      );
      assert.equal(past.slack, -2);
      assert.equal(past.risk, 'BREACHED');
    });

    it('returns unrounded fractional slack hours', () => {
      const result = assess(
        makeInput({
          now: T0,
          lcd: T0 + 2 * HOUR_MS + 20 * MIN_MS,
          checkin: T0 + 10 * HOUR_MS,
        }),
      );
      const expected = 2 + 1 / 3;
      assert.ok(Math.abs(result.slack - expected) < 1e-12);
      assert.notEqual(result.slack, 2);
      assert.notEqual(result.slack, 2.33);
    });
  });

  describe('risk thresholds and escalation', () => {
    it('classifies slack <= 0.5 as BREACHED including exact boundary and negative slack', () => {
      const atBoundary = assess(
        makeInput({
          lcd: T0 + 30 * MIN_MS,
          checkin: T0 + 5 * HOUR_MS,
        }),
      );
      assert.equal(atBoundary.slack, 0.5);
      assert.equal(atBoundary.risk, 'BREACHED');
      assert.equal(atBoundary.escalate, true);

      const zeroSlack = assess(
        makeInput({
          lcd: T0,
          checkin: T0 + 5 * HOUR_MS,
        }),
      );
      assert.equal(zeroSlack.slack, 0);
      assert.equal(zeroSlack.risk, 'BREACHED');
      assert.equal(zeroSlack.escalate, true);

      const negativeSlack = assess(
        makeInput({
          lcd: T0 + HOUR_MS,
          checkin: T0 + 5 * HOUR_MS,
          priority: 'URGENT',
        }),
      );
      assert.equal(negativeSlack.slack, -1);
      assert.equal(negativeSlack.risk, 'BREACHED');
      assert.equal(negativeSlack.escalate, true);
    });

    it('prioritizes BREACHED over AT_RISK when slack <= 0.5 and contacts >= 3', () => {
      const result = assess(
        makeInput({
          lcd: T0 + 30 * MIN_MS,
          history: [
            { agency: 'AG-1', booking: 'BK-100', id: 'c-1' },
            { agency: 'AG-1', booking: 'BK-100', id: 'c-2' },
          ],
        }),
      );
      assert.equal(result.contacts, 3);
      assert.equal(result.slack, 0.5);
      assert.equal(result.risk, 'BREACHED');
      assert.equal(result.escalate, true);
    });

    it('classifies slack in (0.5, 4] as AT_RISK and never escalates', () => {
      const justAboveBreach = assess(
        makeInput({
          lcd: T0 + 30 * MIN_MS + 1_000,
          checkin: T0 + 10 * HOUR_MS,
        }),
      );
      assert.ok(justAboveBreach.slack > 0.5);
      assert.equal(justAboveBreach.risk, 'AT_RISK');
      assert.equal(justAboveBreach.escalate, false);

      const atUpperBoundary = assess(
        makeInput({
          lcd: T0 + 4 * HOUR_MS,
          checkin: T0 + 10 * HOUR_MS,
        }),
      );
      assert.equal(atUpperBoundary.slack, 4);
      assert.equal(atUpperBoundary.risk, 'AT_RISK');
      assert.equal(atUpperBoundary.escalate, false);
    });

    it('classifies contacts >= 3 as AT_RISK even when slack > 4 and never escalates', () => {
      const result = assess(
        makeInput({
          lcd: T0 + 20 * HOUR_MS,
          checkin: T0 + 24 * HOUR_MS,
          history: [
            { agency: 'AG-1', booking: 'BK-100', id: 'c-1' },
            { agency: 'AG-1', booking: 'BK-100', id: 'c-2' },
          ],
        }),
      );
      assert.equal(result.contacts, 3);
      assert.equal(result.slack, 20);
      assert.equal(result.risk, 'AT_RISK');
      assert.equal(result.escalate, false);
    });

    it('classifies slack > 4 with contacts < 3 as HEALTHY and escalate false', () => {
      const result = assess(
        makeInput({
          lcd: T0 + 4 * HOUR_MS + 1_000,
          checkin: T0 + 10 * HOUR_MS,
          history: [{ agency: 'AG-1', booking: 'BK-100', id: 'c-1' }],
        }),
      );
      assert.equal(result.contacts, 2);
      assert.ok(result.slack > 4);
      assert.equal(result.risk, 'HEALTHY');
      assert.equal(result.escalate, false);
    });

    it('suppresses escalation on BREACHED when status is ESCALATED, RESOLVED, or CLOSED', () => {
      for (const status of ['ESCALATED', 'RESOLVED', 'CLOSED']) {
        const result = assess(
          makeInput({
            lcd: T0,
            status,
          }),
        );
        assert.equal(result.risk, 'BREACHED');
        assert.equal(result.escalate, false);
      }
    });
  });

  describe('immutability and validation', () => {
    it('does not mutate input, history, or blackouts', () => {
      const input = deepFreeze(
        makeInput({
          history: [{ agency: 'AG-1', booking: 'BK-100', id: 'c-1' }],
          blackouts: [[T0 + HOUR_MS, T0 + 2 * HOUR_MS]],
        }),
      );
      const result = assess(input);
      assert.deepEqual(result, {
        contacts: 2,
        slack: 9,
        risk: 'HEALTHY',
        escalate: false,
      });
    });

    it('rejects malformed top-level input and invalid scalar fields', () => {
      assert.throws(() => assess());
      assert.throws(() => assess(null));
      assert.throws(() => assess('invalid'));
      assert.throws(() => assess([]));

      assert.throws(() => assess(makeInput({ agency: '' })));
      assert.throws(() => assess(makeInput({ agency: null })));
      assert.throws(() => assess(makeInput({ agency: 123 })));

      assert.throws(() => assess(makeInput({ booking: '' })));
      assert.throws(() => assess(makeInput({ booking: undefined })));
      assert.throws(() => assess(makeInput({ booking: 456 })));

      assert.throws(() => assess(makeInput({ priority: '' })));
      assert.throws(() => assess(makeInput({ priority: null })));
      assert.throws(() => assess(makeInput({ priority: 1 })));

      assert.throws(() => assess(makeInput({ status: '' })));
      assert.throws(() => assess(makeInput({ status: null })));
      assert.throws(() => assess(makeInput({ status: false })));

      assert.throws(() => assess(makeInput({ dependencyHours: -0.1 })));
      assert.throws(() => assess(makeInput({ dependencyHours: NaN })));
      assert.throws(() => assess(makeInput({ dependencyHours: Infinity })));
      assert.throws(() => assess(makeInput({ dependencyHours: '1' })));
    });

    it('rejects non-integer timestamps and malformed history or blackouts', () => {
      for (const badTs of [NaN, Infinity, -Infinity, T0 + 0.5, String(T0), null, undefined]) {
        assert.throws(() => assess(makeInput({ now: badTs })));
        assert.throws(() => assess(makeInput({ lcd: badTs })));
        assert.throws(() => assess(makeInput({ checkin: badTs })));
      }

      assert.throws(() => assess(makeInput({ history: null })));
      assert.throws(() => assess(makeInput({ history: {} })));
      assert.throws(() => assess(makeInput({ history: [null] })));
      assert.throws(() => assess(makeInput({ history: [{ agency: '', booking: 'BK-100', id: 'c-1' }] })));
      assert.throws(() => assess(makeInput({ history: [{ agency: 'AG-1', booking: '', id: 'c-1' }] })));
      assert.throws(() => assess(makeInput({ history: [{ agency: 'AG-1', booking: 'BK-100', id: '' }] })));
      assert.throws(() => assess(makeInput({ history: [{ agency: 'AG-1', booking: 'BK-100', id: 123 }] })));

      assert.throws(() => assess(makeInput({ blackouts: null })));
      assert.throws(() => assess(makeInput({ blackouts: 'bad' })));
      assert.throws(() => assess(makeInput({ blackouts: [null] })));
      assert.throws(() => assess(makeInput({ blackouts: [[T0]] })));
      assert.throws(() => assess(makeInput({ blackouts: [[T0, T0 + 1, T0 + 2]] })));
      assert.throws(() => assess(makeInput({ blackouts: [[T0 + 0.5, T0 + HOUR_MS]] })));
      assert.throws(() => assess(makeInput({ blackouts: [[T0, NaN]] })));
      assert.throws(() => assess(makeInput({ blackouts: [[String(T0), T0 + HOUR_MS]] })));
      assert.throws(() => assess(makeInput({ blackouts: [[T0 + HOUR_MS, T0]] })));
    });
  });
});

describe('selectAgent', () => {
  describe('eligibility filtering', () => {
    it('returns null when agents list is empty', () => {
      assert.equal(selectAgent([], { region: 'EU', hour: 10, skill: 'AIR' }), null);
    });

    it('requires exact region match', () => {
      const agents = [
        makeAgent({ id: 'a1', region: 'eu' }),
        makeAgent({ id: 'a2', region: 'US' }),
      ];
      assert.equal(selectAgent(agents, { region: 'EU', hour: 10, skill: 'AIR' }), null);
    });

    it('handles daytime shifts with inclusive start and exclusive end', () => {
      const agents = [makeAgent({ id: 'day', start: 9, end: 17 })];
      assert.equal(selectAgent(agents, { region: 'EU', hour: 8, skill: 'AIR' }), null);
      assert.equal(selectAgent(agents, { region: 'EU', hour: 9, skill: 'AIR' }), 'day');
      assert.equal(selectAgent(agents, { region: 'EU', hour: 16, skill: 'AIR' }), 'day');
      assert.equal(selectAgent(agents, { region: 'EU', hour: 17, skill: 'AIR' }), null);
    });

    it('handles overnight shifts wrapping UTC midnight with exclusive end', () => {
      const agents = [makeAgent({ id: 'night', start: 22, end: 6 })];
      assert.equal(selectAgent(agents, { region: 'EU', hour: 21, skill: 'AIR' }), null);
      assert.equal(selectAgent(agents, { region: 'EU', hour: 22, skill: 'AIR' }), 'night');
      assert.equal(selectAgent(agents, { region: 'EU', hour: 23, skill: 'AIR' }), 'night');
      assert.equal(selectAgent(agents, { region: 'EU', hour: 0, skill: 'AIR' }), 'night');
      assert.equal(selectAgent(agents, { region: 'EU', hour: 5, skill: 'AIR' }), 'night');
      assert.equal(selectAgent(agents, { region: 'EU', hour: 6, skill: 'AIR' }), null);
    });

    it('handles full-day 0-24 shifts across all UTC hours', () => {
      const agents = [makeAgent({ id: 'full', start: 0, end: 24 })];
      assert.equal(selectAgent(agents, { region: 'EU', hour: 0, skill: 'AIR' }), 'full');
      assert.equal(selectAgent(agents, { region: 'EU', hour: 12, skill: 'AIR' }), 'full');
      assert.equal(selectAgent(agents, { region: 'EU', hour: 23, skill: 'AIR' }), 'full');
    });

    it('requires genuine boolean available === true and ignores truthy non-booleans', () => {
      const agents = [
        makeAgent({ id: 'false-agent', available: false }),
        makeAgent({ id: 'string-true', available: 'true' }),
        makeAgent({ id: 'num-one', available: 1 }),
        makeAgent({ id: 'obj-truthy', available: {} }),
      ];
      assert.equal(selectAgent(agents, { region: 'EU', hour: 10, skill: 'AIR' }), null);

      const withGenuine = [
        ...agents,
        makeAgent({ id: 'real-true', available: true, load: 3, capacity: 4 }),
      ];
      assert.equal(selectAgent(withGenuine, { region: 'EU', hour: 10, skill: 'AIR' }), 'real-true');
    });

    it('requires spare capacity (load < capacity)', () => {
      const agents = [
        makeAgent({ id: 'full', load: 5, capacity: 5 }),
        makeAgent({ id: 'over', load: 6, capacity: 5 }),
      ];
      assert.equal(selectAgent(agents, { region: 'EU', hour: 10, skill: 'AIR' }), null);

      const zeroLoad = [makeAgent({ id: 'idle', load: 0, capacity: 5 })];
      assert.equal(selectAgent(zeroLoad, { region: 'EU', hour: 10, skill: 'AIR' }), 'idle');
    });

    it('requires exact matching skill', () => {
      const agents = [
        makeAgent({ id: 'wrong-case', skills: ['air'] }),
        makeAgent({ id: 'other', skills: ['HOTEL', 'RAIL'] }),
        makeAgent({ id: 'none', skills: [] }),
      ];
      assert.equal(selectAgent(agents, { region: 'EU', hour: 10, skill: 'AIR' }), null);
    });
  });

  describe('utilization ranking and deterministic tie-breaking', () => {
    it('selects lowest utilization rather than lowest raw load', () => {
      const agents = [
        makeAgent({ id: 'low-load-high-util', load: 2, capacity: 4 }), // 0.50
        makeAgent({ id: 'higher-load-low-util', load: 3, capacity: 10 }), // 0.30
      ];
      assert.equal(selectAgent(agents, { region: 'EU', hour: 10, skill: 'AIR' }), 'higher-load-low-util');
    });

    it('breaks utilization ties deterministically by lexical ID regardless of input order', () => {
      const a = makeAgent({ id: 'agent-10', load: 1, capacity: 2 });
      const b = makeAgent({ id: 'agent-2', load: 3, capacity: 6 });
      const c = makeAgent({ id: 'agent-a', load: 2, capacity: 4 });
      const d = makeAgent({ id: 'agent-b', load: 4, capacity: 8 });
      const ctx = { region: 'EU', hour: 10, skill: 'AIR' };

      assert.equal(selectAgent([d, b, c, a], ctx), 'agent-10');
      assert.equal(selectAgent([a, c, b, d], ctx), 'agent-10');
      assert.equal(selectAgent([d, c], ctx), 'agent-a');
      assert.equal(selectAgent([c, d], ctx), 'agent-a');
    });
  });

  describe('immutability and validation', () => {
    it('does not mutate agents or context', () => {
      const agents = deepFreeze([
        makeAgent({ id: 'agent-b', load: 2, capacity: 4 }),
        makeAgent({ id: 'agent-a', load: 1, capacity: 4 }),
      ]);
      const context = deepFreeze({ region: 'EU', hour: 10, skill: 'AIR' });
      assert.equal(selectAgent(agents, context), 'agent-a');
    });

    it('rejects malformed agents, context, or agent fields', () => {
      const validCtx = { region: 'EU', hour: 10, skill: 'AIR' };
      const validAgent = makeAgent();

      assert.throws(() => selectAgent(null, validCtx));
      assert.throws(() => selectAgent({}, validCtx));
      assert.throws(() => selectAgent('bad', validCtx));

      assert.throws(() => selectAgent([validAgent], null));
      assert.throws(() => selectAgent([validAgent], []));
      assert.throws(() => selectAgent([validAgent], { region: '', hour: 10, skill: 'AIR' }));
      assert.throws(() => selectAgent([validAgent], { region: 'EU', hour: 10, skill: '' }));
      assert.throws(() => selectAgent([validAgent], { region: 'EU', hour: -1, skill: 'AIR' }));
      assert.throws(() => selectAgent([validAgent], { region: 'EU', hour: 24, skill: 'AIR' }));
      assert.throws(() => selectAgent([validAgent], { region: 'EU', hour: NaN, skill: 'AIR' }));
      assert.throws(() => selectAgent([validAgent], { region: 'EU', hour: '10', skill: 'AIR' }));

      assert.throws(() => selectAgent([null], validCtx));
      assert.throws(() => selectAgent([makeAgent({ id: '' })], validCtx));
      assert.throws(() => selectAgent([makeAgent({ id: 123 })], validCtx));
      assert.throws(() => selectAgent([makeAgent({ region: '' })], validCtx));
      assert.throws(() => selectAgent([makeAgent({ start: -1 })], validCtx));
      assert.throws(() => selectAgent([makeAgent({ end: 25 })], validCtx));
      assert.throws(() => selectAgent([makeAgent({ start: NaN })], validCtx));
      assert.throws(() => selectAgent([makeAgent({ load: -1 })], validCtx));
      assert.throws(() => selectAgent([makeAgent({ load: NaN })], validCtx));
      assert.throws(() => selectAgent([makeAgent({ capacity: 0 })], validCtx));
      assert.throws(() => selectAgent([makeAgent({ capacity: -2 })], validCtx));
      assert.throws(() => selectAgent([makeAgent({ capacity: NaN })], validCtx));
      assert.throws(() => selectAgent([makeAgent({ skills: 'AIR' })], validCtx));
      assert.throws(() => selectAgent([makeAgent({ skills: [123] })], validCtx));
    });
  });
});

