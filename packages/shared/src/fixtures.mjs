// Fixture IDs and the frozen clock for the first integrated test (journeys A + D), as agreed with Dot.
export const FIXTURE = Object.freeze({
  now: '2026-12-17T08:00:00.000Z',
  bookingRef: 'TBOH-77419',
  lcd: '2026-12-17T13:00:00.000Z',
  checkIn: '2026-12-18T14:00:00.000Z',
  agencies: {
    DXB: { code: 'DXB', name: 'Al Riyadh Travel', region: 'MEA', tier: 'PLATINUM' },
    LON: { code: 'LON', name: 'Britannia Holidays', region: 'EU', tier: 'GOLD' },
    RUH: { code: 'RUH', name: 'Najd Journeys', region: 'MEA', tier: 'SILVER' },
  },
  users: {
    dxb: 'agency.dxb@alriyadh.ae',
    lon: 'agency.lon@britannia.co.uk',
    ruh: 'agency.ruh@najdjourneys.sa',
    tariq: 'tariq.agent@tbo.com',
    elena: 'elena.agent@tbo.com',
    priya: 'priya.em@tbo.com',
    vikram: 'vikram.lead@tbo.com',
  },
  // Agency DXB: two refund priors on TBOH-77419; the third contact (created in the journey) links to both.
  priors: [77417, 77418],
  thirdContact: 77419,
  // Agency LON holds the same reference on its own booking and must never show in DXB results.
  otherAgencyTicket: 88110,
  // Expected for the third contact: NORMAL priority, Finance pending (120 min reserve) -> 180 min -> AT_RISK.
  expectedSlackMinutes: 180,
  expectedSla: 'AT_RISK',
});

/**
 * @deprecated The demo tenant's queue codes, kept only until the web app reads GET /api/org/config.
 * Queues are tenant data (apps/api/seed-data); do not add new uses.
 */
export const QUEUES = /** @type {const} */ (['TRIAGE', 'MEA_OPS', 'EU_OPS', 'FINANCE', 'ESCALATIONS']);
