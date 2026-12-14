import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateTravelSlack,
  evaluateCaseRisk,
  calculateQscore,
  assessCase,
  normalizeTboh,
  routeCase,
} from './domain.mjs';

describe('calculateTravelSlack', () => {
  it('computes slack from earliest of LCD and checkin minus merged blackout overlaps and buffers', () => {
    const result = calculateTravelSlack(
      {
        lcd: '2026-12-14T18:00:00Z',
        checkin: '2026-12-14T20:00:00Z',
        blackoutIntervals: [
          { start: '2026-12-14T11:00:00Z', end: '2026-12-14T13:00:00Z' }, // 2h overlap
          { start: '2026-12-14T12:00:00Z', end: '2026-12-14T14:00:00Z' }, // overlaps previous -> merged 11:00-14:00 = 3h
          { start: '2026-12-14T08:00:00Z', end: '2026-12-14T10:00:00Z' }, // before now -> 0h
          { start: '2026-12-14T17:30:00Z', end: '2026-12-14T19:00:00Z' }, // 0.5h before 18:00 LCD
        ],
        dependencies: ['finance'],
        priority: 'urgent',
      },
      '2026-12-14T10:00:00Z'
    );

    // Raw hours from 10:00 to min(18:00, 20:00) = 8h
    // Blackout overlap: [11:00, 14:00] (3h) + [17:30, 18:00] (0.5h) = 3.5h
    // Dependency buffer (finance or DMC): 2h
    // Priority buffer (urgent): 2h
    // Slack = 8 - 3.5 - 2 - 2 = 0.5h
    assert.equal(result.rawHours, 8);
    assert.equal(result.blackoutHours, 3.5);
    assert.equal(result.dependencyBufferHours, 2);
    assert.equal(result.priorityBufferHours, 2);
    assert.equal(result.slackHours, 0.5);
  });

  it('applies 2h dependency buffer once for DMC or finance+DMC and 1h for high priority', () => {
    const dmcHigh = calculateTravelSlack(
      {
        checkin: '2026-12-14T16:00:00Z',
        dependencies: ['dmc', 'finance'],
        priority: 'high',
      },
      '2026-12-14T10:00:00Z'
    );
    assert.equal(dmcHigh.rawHours, 6);
    assert.equal(dmcHigh.dependencyBufferHours, 2);
    assert.equal(dmcHigh.priorityBufferHours, 1);
    assert.equal(dmcHigh.slackHours, 3);
  });

  it('supports negative slack when past deadline or buffers exceed remaining time, with zero blackout when already expired', () => {
    const past = calculateTravelSlack(
      {
        lcd: '2026-12-14T09:00:00Z',
        blackoutIntervals: [{ start: '2026-12-14T09:30:00Z', end: '2026-12-14T10:30:00Z' }],
        priority: 'normal',
      },
      '2026-12-14T10:00:00Z'
    );
    assert.equal(past.rawHours, -1);
    assert.equal(past.blackoutHours, 0);
    assert.equal(past.slackHours, -1);
  });

  it('validates missing deadlines, invalid blackout intervals, and unknown priority', () => {
    assert.throws(
      () => calculateTravelSlack({ priority: 'normal' }, '2026-12-14T10:00:00Z'),
      /deadline|lcd|checkin/i
    );
    assert.throws(
      () =>
        calculateTravelSlack(
          {
            lcd: '2026-12-14T12:00:00Z',
            blackoutIntervals: [{ start: '2026-12-14T13:00:00Z', end: '2026-12-14T12:00:00Z' }],
          },
          '2026-12-14T10:00:00Z'
        ),
      /interval|start|end/i
    );
    assert.throws(
      () =>
        calculateTravelSlack(
          {
            lcd: '2026-12-14T12:00:00Z',
            priority: 'critical',
          },
          '2026-12-14T10:00:00Z'
        ),
      /priority/i
    );
  });
});

describe('evaluateCaseRisk', () => {
  it('marks slack <= 0.5h as breached with autoEM', () => {
    const atBoundary = evaluateCaseRisk({ slackHours: 0.5, contacts: 0 });
    assert.equal(atBoundary.status, 'breached');
    assert.equal(atBoundary.autoEM, true);

    const negative = evaluateCaseRisk({ slackHours: -1.5, contacts: 4 });
    assert.equal(negative.status, 'breached');
    assert.equal(negative.autoEM, true);
  });

  it('marks slack <= 4h or contacts >= 3 as at_risk without autoEM', () => {
    const bySlackBoundary = evaluateCaseRisk({ slackHours: 4, contacts: 2 });
    assert.equal(bySlackBoundary.status, 'at_risk');
    assert.equal(bySlackBoundary.autoEM, false);

    const justAboveBreach = evaluateCaseRisk({ slackHours: 0.51, contacts: 0 });
    assert.equal(justAboveBreach.status, 'at_risk');
    assert.equal(justAboveBreach.autoEM, false);

    const byContacts = evaluateCaseRisk({ slackHours: 10, contacts: 3 });
    assert.equal(byContacts.status, 'at_risk');
    assert.equal(byContacts.autoEM, false);

    const both = evaluateCaseRisk({ slackHours: 2, contacts: 5 });
    assert.equal(both.status, 'at_risk');
    assert.equal(both.reasons.length, 2);
  });

  it('marks slack > 4h and contacts < 3 as on_track', () => {
    const ok = evaluateCaseRisk({ slackHours: 4.1, contacts: 2 });
    assert.equal(ok.status, 'on_track');
    assert.equal(ok.autoEM, false);
    assert.deepEqual(ok.reasons, []);
  });

  it('validates slackHours and contacts', () => {
    assert.throws(() => evaluateCaseRisk({ slackHours: Number.NaN, contacts: 0 }), /slack/i);
    assert.throws(() => evaluateCaseRisk({ slackHours: 2, contacts: -1 }), /contacts/i);
  });
});

describe('calculateQscore', () => {
  it('computes 100/max(0.5, slack) + 25*(4-tier) + 15*contacts', () => {
    assert.equal(calculateQscore({ slackHours: 0.5, tier: 1, contacts: 3 }), 320);
    assert.equal(calculateQscore({ slackHours: -2, tier: 1, contacts: 0 }), 275);
    assert.equal(calculateQscore({ slackHours: 10, tier: 4, contacts: 0 }), 10);
    assert.equal(calculateQscore({ slackHours: 4, tier: 2, contacts: 2 }), 25 + 50 + 30);
  });

  it('validates tier range [1,4], contacts >= 0, and finite slackHours', () => {
    assert.throws(() => calculateQscore({ slackHours: 2, tier: 0, contacts: 0 }), /tier/i);
    assert.throws(() => calculateQscore({ slackHours: 2, tier: 5, contacts: 0 }), /tier/i);
    assert.throws(() => calculateQscore({ slackHours: 2, tier: 2, contacts: -1 }), /contacts/i);
    assert.throws(() => calculateQscore({ slackHours: Infinity, tier: 2, contacts: 0 }), /slack/i);
  });
});

describe('assessCase', () => {
  it('composes travel slack, risk evaluation, and Qscore', () => {
    const assessment = assessCase(
      {
        id: 'CASE-1',
        lcd: '2026-12-14T14:30:00Z',
        checkin: '2026-12-14T18:00:00Z',
        blackoutIntervals: [],
        dependencies: ['finance'],
        priority: 'urgent',
        tier: 1,
        contacts: 3,
      },
      '2026-12-14T10:00:00Z'
    );

    // 4.5h raw - 2h finance - 2h urgent = 0.5h slack
    assert.equal(assessment.slack.slackHours, 0.5);
    assert.equal(assessment.risk.status, 'breached');
    assert.equal(assessment.risk.autoEM, true);
    assert.equal(assessment.qscore, 320);
  });
});

describe('normalizeTboh', () => {
  it('normalizes a single capacity-bounded TBOH entry and clamps over-capacity to 1', () => {
    const within = normalizeTboh({ tboh: 3, capacity: 6 });
    assert.equal(within.raw, 3);
    assert.equal(within.ratio, 0.5);
    assert.equal(within.normalized, 0.5);

    const overloaded = normalizeTboh({ load: 8, capacity: 5 });
    assert.equal(overloaded.raw, 8);
    assert.equal(overloaded.ratio, 1.6);
    assert.equal(overloaded.normalized, 1);

    const zeroCap = normalizeTboh({ load: 0, capacity: 0 });
    assert.equal(zeroCap.ratio, 0);
    assert.equal(zeroCap.normalized, 0);
  });

  it('normalizes arrays using minmax, max, sum, or capacity methods', () => {
    const minmax = normalizeTboh([10, 20, 30]);
    assert.deepEqual(
      minmax.map((item) => item.normalized),
      [0, 0.5, 1]
    );

    const maxNorm = normalizeTboh([
      { id: 'a1', tboh: 2 },
      { id: 'a2', tboh: 8 },
    ], { method: 'max' });
    assert.deepEqual(
      maxNorm.map((item) => ({ id: item.id, normalized: item.normalized })),
      [
        { id: 'a1', normalized: 0.25 },
        { id: 'a2', normalized: 1 },
      ]
    );

    const sumNorm = normalizeTboh([2, 6, 2], { method: 'sum' });
    assert.deepEqual(
      sumNorm.map((item) => item.normalized),
      [0.2, 0.6, 0.2]
    );

    const capacityNorm = normalizeTboh([
      { id: 'a1', load: 2, capacity: 4 },
      { id: 'a2', load: 5, capacity: 5 },
    ]);
    assert.deepEqual(
      capacityNorm.map((item) => ({ id: item.id, normalized: item.normalized, method: item.method })),
      [
        { id: 'a1', normalized: 0.5, method: 'capacity' },
        { id: 'a2', normalized: 1, method: 'capacity' },
      ]
    );
  });

  it('handles empty arrays and uniform arrays without NaN', () => {
    assert.deepEqual(normalizeTboh([]), []);
    const uniform = normalizeTboh([5, 5, 5], { method: 'minmax' });
    assert.deepEqual(
      uniform.map((item) => item.normalized),
      [0, 0, 0]
    );
    const allZeroMax = normalizeTboh([0, 0], { method: 'max' });
    assert.deepEqual(
      allZeroMax.map((item) => item.normalized),
      [0, 0]
    );
  });

  it('validates negative values and unknown normalization methods', () => {
    assert.throws(() => normalizeTboh([-1, 2]), /negative|>= 0/i);
    assert.throws(() => normalizeTboh([1, 2], { method: 'zscore' }), /method/i);
  });
});

describe('routeCase', () => {
  const now = '2026-12-14T10:00:00Z';

  it('selects the eligible regional agent with lowest normalized TBOH / utilization and explains rejections', () => {
    const decision = routeCase(
      {
        id: 'CASE-100',
        region: 'EMEA',
        priority: 'normal',
        requiredSkills: ['rebooking', 'finance'],
      },
      [
        {
          id: 'agent-offshift',
          region: 'EMEA',
          available: true,
          shift: { start: '2026-12-14T12:00:00Z', end: '2026-12-14T20:00:00Z' },
          skills: ['rebooking', 'finance'],
          load: 1,
          capacity: 5,
        },
        {
          id: 'agent-unavailable',
          region: 'EMEA',
          availability: 'busy',
          onShift: true,
          skills: ['rebooking', 'finance'],
          load: 0,
          capacity: 5,
        },
        {
          id: 'agent-missing-skill',
          region: 'EMEA',
          available: true,
          onShift: true,
          skills: ['rebooking'],
          load: 1,
          capacity: 5,
        },
        {
          id: 'agent-full',
          region: 'EMEA',
          available: true,
          onShift: true,
          skills: ['rebooking', 'finance'],
          load: 4,
          capacity: 4,
        },
        {
          id: 'agent-higher-load',
          region: 'EMEA',
          available: true,
          onShift: true,
          skills: ['rebooking', 'finance'],
          load: 3,
          capacity: 5,
        },
        {
          id: 'agent-best',
          region: 'EMEA',
          available: true,
          shift: { start: '2026-12-14T08:00:00Z', end: '2026-12-14T16:00:00Z' },
          skills: ['REBOOKING', 'Finance', 'vip'],
          load: 2,
          capacity: 5,
        },
      ],
      { now }
    );

    assert.equal(decision.assignedAgentId, 'agent-best');
    assert.equal(decision.mode, 'regional');
    assert.equal(decision.selectedAgent.id, 'agent-best');
    assert.equal(decision.selectedAgent.normalizedTboh, 0.4);
    assert.ok(decision.reasons.length > 0);

    const byId = Object.fromEntries(decision.candidates.map((c) => [c.agentId, c]));
    assert.equal(byId['agent-offshift'].checks.shift, false);
    assert.equal(byId['agent-unavailable'].checks.availability, false);
    assert.equal(byId['agent-missing-skill'].checks.skills, false);
    assert.deepEqual(byId['agent-missing-skill'].missingSkills, ['finance']);
    assert.equal(byId['agent-full'].checks.capacity, false);
    assert.equal(byId['agent-higher-load'].eligibleRegional, true);
    assert.equal(byId['agent-higher-load'].selected, false);
    assert.equal(byId['agent-best'].selected, true);
  });

  it('triggers global urgent overflow when no regional agent qualifies and case is urgent', () => {
    const decision = routeCase(
      {
        id: 'CASE-200',
        region: 'APAC',
        priority: 'urgent',
        requiredSkills: ['dmc'],
      },
      [
        {
          id: 'apac-full',
          region: 'APAC',
          available: true,
          onShift: true,
          skills: ['dmc'],
          load: 5,
          capacity: 5,
        },
        {
          id: 'amer-eligible',
          region: 'AMER',
          available: true,
          onShift: true,
          skills: ['dmc'],
          load: 1,
          capacity: 4,
        },
      ],
      { now }
    );

    assert.equal(decision.assignedAgentId, 'amer-eligible');
    assert.equal(decision.mode, 'global_urgent_overflow');
    assert.ok(decision.reasons.some((r) => /overflow/i.test(r)));
  });

  it('does not overflow globally for non-urgent cases', () => {
    const decision = routeCase(
      {
        id: 'CASE-201',
        region: 'APAC',
        priority: 'high',
        requiredSkills: ['dmc'],
      },
      [
        {
          id: 'amer-eligible',
          region: 'AMER',
          available: true,
          onShift: true,
          skills: ['dmc'],
          load: 1,
          capacity: 4,
        },
      ],
      { now }
    );

    assert.equal(decision.assignedAgentId, null);
    assert.equal(decision.mode, 'unassigned');
    assert.equal(decision.selectedAgent, null);
    assert.equal(decision.candidates[0].checks.region, false);
  });

  it('breaks ties deterministically by normalizedTboh, utilization, load, remaining capacity, then id', () => {
    const decision = routeCase(
      {
        id: 'CASE-300',
        region: 'EMEA',
        priority: 'normal',
        requiredSkills: [],
      },
      [
        {
          id: 'b-agent',
          region: 'EMEA',
          available: true,
          onShift: true,
          skills: [],
          load: 2,
          capacity: 4, // 0.5
        },
        {
          id: 'a-agent',
          region: 'EMEA',
          available: true,
          onShift: true,
          skills: [],
          load: 2,
          capacity: 4, // 0.5 -> lexical id wins over b-agent
        },
      ],
      { now }
    );

    assert.equal(decision.assignedAgentId, 'a-agent');
  });
});

describe('additional edge cases and contracts', () => {
  it('assessCase defaults tier=4 and contacts=0 and marks >=3 contacts at_risk', () => {
    const assessed = assessCase(
      {
        id: 'CASE-DEFAULT',
        lcd: '2026-12-14T20:00:00Z',
        contacts: 3,
      },
      '2026-12-14T10:00:00Z'
    );
    assert.equal(assessed.slack.slackHours, 10);
    assert.equal(assessed.risk.status, 'at_risk');
    assert.equal(assessed.risk.autoEM, false);
    assert.equal(assessed.qscore, 10 + 0 + 45);
  });

  it('routeCase respects explicit agent tboh, allowGlobalUrgentOverflow=false, and validates inputs', () => {
    const now = '2026-12-14T10:00:00Z';
    const explicitTboh = routeCase(
      { region: 'EMEA', priority: 'normal', requiredSkills: [] },
      [
        {
          id: 'low-load-high-tboh',
          region: 'EMEA',
          available: true,
          onShift: true,
          skills: [],
          load: 1,
          capacity: 5,
          tboh: 9,
          maxTboh: 10,
        },
        {
          id: 'higher-load-low-tboh',
          region: 'EMEA',
          available: true,
          onShift: true,
          skills: [],
          load: 2,
          capacity: 5,
          tboh: 2,
          maxTboh: 10,
        },
      ],
      { now }
    );
    assert.equal(explicitTboh.assignedAgentId, 'higher-load-low-tboh');

    const overflowDisabled = routeCase(
      { region: 'APAC', priority: 'urgent', requiredSkills: [] },
      [
        {
          id: 'amer-1',
          region: 'AMER',
          available: true,
          onShift: true,
          skills: [],
          load: 0,
          capacity: 5,
        },
      ],
      { now, allowGlobalUrgentOverflow: false }
    );
    assert.equal(overflowDisabled.assignedAgentId, null);
    assert.equal(overflowDisabled.mode, 'unassigned');

    assert.throws(
      () => routeCase({ region: 'EMEA', requiredSkills: 'dmc' }, [], { now }),
      /requiredSkills/i
    );
  });
});
