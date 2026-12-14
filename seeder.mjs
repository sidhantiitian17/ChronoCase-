import { classifyIntent, evaluateTicketMetrics } from './policy.mjs';

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

const SYNTHETIC_AGENCIES = [
  { agency: 'DXB', region: 'UAE', email: 'ops@dxb-travel.example' },
  { agency: 'LON', region: 'UK', email: 'desk@lon-voyages.example' },
  { agency: 'SIN', region: 'APAC', email: 'support@sin-holidays.example' },
  { agency: 'RUH', region: 'KSA', email: 'care@ruh-tours.example' },
];

const SYNTHETIC_TEMPLATES = [
  {
    intent: 'AMENDMENT',
    theme: 'Date Amendment',
    titlePrefix: 'Date Amendment',
    desc: 'Agency requested check-in date and room occupancy update.',
    queue: 'R104',
    priority: 'NORMAL',
  },
  {
    intent: 'REFUND',
    theme: 'Refund Processing',
    titlePrefix: 'Cancellation Refund',
    desc: 'Refund settlement requested after supplier cancellation waiver.',
    queue: 'REFUNDS',
    priority: 'HIGH',
  },
  {
    intent: 'VOUCHER',
    theme: 'Voucher Issuance',
    titlePrefix: 'HCN Voucher Reissue',
    desc: 'Hotel confirmation number missing from supplier voucher.',
    queue: 'L1_OPS',
    priority: 'NORMAL',
  },
  {
    intent: 'CANCELLATION',
    theme: 'Late Cancellation',
    titlePrefix: 'LCD Waiver Request',
    desc: 'Guest flight delayed; requesting last cancellation date waiver.',
    queue: 'ESCALATIONS',
    priority: 'HIGH',
  },
  {
    intent: 'BILLING',
    theme: 'Invoice & Settlement',
    titlePrefix: 'VAT Invoice Reconciliation',
    desc: 'Agency statement mismatch on net payable hotel folio.',
    queue: 'FINANCE',
    priority: 'LOW',
  },
];

const OWNERS = ['tariq', 'elena', 'priya', null];

export function seedDatabaseIfEmpty(db, { nowMs = Date.now(), seedCount = 55000 } = {}) {
  if (seedCount <= 0) return;
  const existing = db.prepare('SELECT COUNT(*) AS c FROM tickets').get();
  if (existing.c > 0) return;

  db.exec('BEGIN IMMEDIATE');
  try {
    const insertBooking = db.prepare(
      `INSERT OR IGNORE INTO bookings (tboh, agency, region, hotel, lcd, checkin)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    const insertTicket = db.prepare(
      `INSERT INTO tickets (
        id, tboh, agency, region, title, description, priority, intent, confidence,
        status, queue, owner, reason, slack, sla, score, contacts_json, lcd, checkin,
        dependencies_json, theme, bug, created_at, updated_at, is_demo
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertEvent = db.prepare(
      `INSERT INTO events (ticket_id, at, text, visibility) VALUES (?, ?, ?, ?)`
    );
    const insertComment = db.prepare(
      `INSERT INTO comments (ticket_id, author, text, kind, created_at) VALUES (?, ?, ?, ?, ?)`
    );
    const insertThread = db.prepare(
      `INSERT INTO threads (ticket_id, to_addr, cc_addr, pinned_cc) VALUES (?, ?, ?, ?)`
    );
    const insertThreadMessage = db.prepare(
      `INSERT INTO thread_messages (thread_id, ticket_id, text, to_addr, cc_addr, created_at) VALUES (?, ?, ?, ?, ?, ?)`
    );
    const insertRefund = db.prepare(
      `INSERT INTO refunds (ticket_id, cents, status, by_user, approved_by, executed_by, idempotency_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?)`
    );

    const addCuratedTicket = (spec) => {
      const metrics = evaluateTicketMetrics(spec, nowMs);
      insertBooking.run(
        spec.tboh,
        spec.agency,
        spec.region,
        spec.hotel || spec.title,
        spec.lcd,
        spec.checkin
      );
      insertTicket.run(
        spec.id,
        spec.tboh,
        spec.agency,
        spec.region,
        spec.title,
        spec.description,
        spec.priority,
        spec.intent,
        spec.confidence,
        spec.status,
        spec.queue,
        spec.owner,
        metrics.reason,
        metrics.slack,
        metrics.sla,
        metrics.score,
        JSON.stringify(spec.contacts || []),
        spec.lcd,
        spec.checkin,
        JSON.stringify(spec.dependencies || []),
        spec.theme,
        spec.bug || null,
        spec.createdAt,
        spec.updatedAt || spec.createdAt,
        spec.isDemo ? 1 : 0
      );
      for (const ev of spec.events || []) {
        insertEvent.run(spec.id, ev.at, ev.text, ev.visibility || 'public');
      }
      for (const c of spec.comments || []) {
        insertComment.run(spec.id, c.author, c.text, c.kind, spec.createdAt);
      }
      for (const th of spec.threads || []) {
        const res = insertThread.run(spec.id, th.to, th.cc, th.cc);
        const threadId = Number(res.lastInsertRowid);
        for (const msg of th.messages || []) {
          insertThreadMessage.run(threadId, spec.id, msg.text, msg.to, msg.cc, spec.createdAt);
        }
      }
      for (const r of spec.refunds || []) {
        insertRefund.run(
          spec.id,
          r.cents,
          r.status,
          r.by,
          r.key,
          spec.createdAt,
          spec.createdAt
        );
      }
    };

    // Curated bookings for agency requesters to create new tickets cleanly
    const standardLcd = new Date(nowMs + 18 * MS_PER_HOUR).toISOString();
    const standardCheckin = new Date(nowMs + 24 * MS_PER_HOUR).toISOString();
    insertBooking.run('TBOH-DXB-101', 'DXB', 'UAE', 'Atlantis The Palm', standardLcd, standardCheckin);
    insertBooking.run('TBOH-DXB-102', 'DXB', 'UAE', 'Al Riyadh Palace', standardLcd, standardCheckin);
    insertBooking.run('TBOH-LON-201', 'LON', 'UK', 'Savoy London', standardLcd, standardCheckin);
    insertBooking.run('TBOH-LON-202', 'LON', 'UK', 'Claridges Mayfair', standardLcd, standardCheckin);
    insertBooking.run('TBOH-SIN-301', 'SIN', 'APAC', 'Marina Bay Sands', standardLcd, standardCheckin);
    insertBooking.run('TBOH-RUH-401', 'RUH', 'KSA', 'Four Seasons Riyadh', standardLcd, standardCheckin);

    let inserted = 0;

    // 1. TBOH-77419 + 2 priors (Al Riyadh refund, dxb)
    addCuratedTicket({
      id: 77417,
      tboh: 'TBOH-77419',
      agency: 'DXB',
      region: 'UAE',
      hotel: 'Al Riyadh Grand Hotel',
      title: 'Al Riyadh Grand Hotel - Early Check-in Amendment (Prior 1)',
      description: 'Prior amendment logged for TBOH-77419 early arrival.',
      priority: 'NORMAL',
      intent: 'AMENDMENT',
      confidence: 0.91,
      status: 'CLOSED',
      queue: 'L1_OPS',
      owner: 'elena',
      contacts: [{ name: 'DXB Agency Desk', role: 'AGENCY', email: 'ops@dxb-travel.example' }],
      lcd: new Date(nowMs - 10 * MS_PER_DAY).toISOString(),
      checkin: new Date(nowMs + 48 * MS_PER_HOUR).toISOString(),
      dependencies: [],
      theme: 'Date Amendment',
      createdAt: nowMs - 12 * MS_PER_DAY,
      isDemo: true,
      events: [{ at: new Date(nowMs - 12 * MS_PER_DAY).toISOString(), text: 'Prior ticket closed after hotel confirmed early check-in.' }],
      comments: [{ author: 'dxb', text: 'Guest arriving at 09:00 local.', kind: 'public' }],
    });

    addCuratedTicket({
      id: 77418,
      tboh: 'TBOH-77419',
      agency: 'DXB',
      region: 'UAE',
      hotel: 'Al Riyadh Grand Hotel',
      title: 'Al Riyadh Grand Hotel - Voucher Reissue (Prior 2)',
      description: 'Prior voucher reissue with updated HCN for TBOH-77419.',
      priority: 'NORMAL',
      intent: 'VOUCHER',
      confidence: 0.9,
      status: 'RESOLVED',
      queue: 'L1_OPS',
      owner: 'tariq',
      contacts: [{ name: 'DXB Agency Desk', role: 'AGENCY', email: 'ops@dxb-travel.example' }],
      lcd: new Date(nowMs - 4 * MS_PER_DAY).toISOString(),
      checkin: new Date(nowMs + 48 * MS_PER_HOUR).toISOString(),
      dependencies: [],
      theme: 'Voucher Issuance',
      createdAt: nowMs - 5 * MS_PER_DAY,
      isDemo: true,
      events: [{ at: new Date(nowMs - 5 * MS_PER_DAY).toISOString(), text: 'Reissued voucher with HCN #AR-9082.' }],
    });

    addCuratedTicket({
      id: 77419,
      tboh: 'TBOH-77419',
      agency: 'DXB',
      region: 'UAE',
      hotel: 'Al Riyadh Grand Hotel',
      title: 'Al Riyadh Grand Hotel - Duplicate Charge Refund',
      description: 'Agency dxb reports duplicate card settlement on TBOH-77419; refund requested before LCD.',
      priority: 'URGENT',
      intent: 'REFUND',
      confidence: 0.96,
      status: 'OPEN',
      queue: 'REFUNDS',
      owner: null,
      contacts: [
        { name: 'DXB Agency Desk', role: 'AGENCY', email: 'ops@dxb-travel.example' },
        { name: 'Al Riyadh Reservations', role: 'HOTEL', email: 'desk@alriyadh.example' },
      ],
      lcd: new Date(nowMs + 7 * MS_PER_HOUR).toISOString(),
      checkin: new Date(nowMs + 12 * MS_PER_HOUR).toISOString(),
      dependencies: ['finance'],
      theme: 'Refund Processing',
      createdAt: nowMs - 2 * MS_PER_HOUR,
      isDemo: true,
      events: [{ at: new Date(nowMs - 2 * MS_PER_HOUR).toISOString(), text: 'Ticket opened by dxb for duplicate charge refund.' }],
      comments: [
        { author: 'dxb', text: 'Please refund duplicate debit of 850.00 USD on TBOH-77419.', kind: 'public' },
        { author: 'tariq', text: 'Internal check: supplier folio confirms double capture.', kind: 'internal' },
      ],
      threads: [
        {
          to: 'desk@alriyadh.example',
          cc: 'finance@tbo.example,ops@dxb-travel.example',
          messages: [
            {
              text: 'Confirming duplicate settlement reference on TBOH-77419.',
              to: 'desk@alriyadh.example',
              cc: 'finance@tbo.example,ops@dxb-travel.example',
            },
          ],
        },
      ],
    });

    // 2. 88301 Dubai amendment tariq R104
    addCuratedTicket({
      id: 88301,
      tboh: 'TBOH-88301',
      agency: 'DXB',
      region: 'UAE',
      hotel: 'Dubai Marina Resort',
      title: 'Dubai Marina Resort - Room & Date Amendment',
      description: 'Dubai booking amendment assigned to tariq in R104 queue.',
      priority: 'HIGH',
      intent: 'AMENDMENT',
      confidence: 0.94,
      status: 'IN_PROGRESS',
      queue: 'R104',
      owner: 'tariq',
      contacts: [
        { name: 'DXB Agency Desk', role: 'AGENCY', email: 'ops@dxb-travel.example' },
        { name: 'Dubai Marina Desk', role: 'HOTEL', email: 'res@dubaimarina.example' },
      ],
      lcd: new Date(nowMs + 9 * MS_PER_HOUR).toISOString(),
      checkin: new Date(nowMs + 16 * MS_PER_HOUR).toISOString(),
      dependencies: [],
      theme: 'Date Amendment',
      createdAt: nowMs - 3 * MS_PER_HOUR,
      isDemo: true,
      events: [{ at: new Date(nowMs - 3 * MS_PER_HOUR).toISOString(), text: 'Assigned to tariq in queue R104.', visibility: 'internal' }],
      threads: [
        {
          to: 'res@dubaimarina.example',
          cc: 'r104@tbo.example,ops@dxb-travel.example',
          messages: [
            {
              text: 'Requesting +1 night extension for TBOH-88301.',
              to: 'res@dubaimarina.example',
              cc: 'r104@tbo.example,ops@dxb-travel.example',
            },
          ],
        },
      ],
    });

    // 3. 99104 slack 3 finance pending, Priya queue
    // domain.mjs: priority HIGH (1h) + dependencies ['finance'] (2h) + rawHours 6h => slack === 3h!
    addCuratedTicket({
      id: 99104,
      tboh: 'TBOH-99104',
      agency: 'LON',
      region: 'UK',
      hotel: 'Mayfair Grand London',
      title: 'Mayfair Grand London - Finance Pending Refund',
      description: 'Finance approval pending in Priya queue with 3h travel slack.',
      priority: 'HIGH',
      intent: 'REFUND',
      confidence: 0.95,
      status: 'PENDING_FINANCE',
      queue: 'Priya',
      owner: 'priya',
      contacts: [{ name: 'LON Voyages', role: 'AGENCY', email: 'desk@lon-voyages.example' }],
      lcd: new Date(nowMs + 6 * MS_PER_HOUR).toISOString(),
      checkin: new Date(nowMs + 10 * MS_PER_HOUR).toISOString(),
      dependencies: ['finance'],
      theme: 'Refund Processing',
      createdAt: nowMs - 4 * MS_PER_HOUR,
      isDemo: true,
      reasonOverride: 'Finance approval pending; 3h travel slack remaining',
      events: [{ at: new Date(nowMs - 4 * MS_PER_HOUR).toISOString(), text: 'Queued to Priya; awaiting independent finance approval.', visibility: 'internal' }],
      refunds: [{ cents: 45000, status: 'PENDING', by: 'priya', key: 'seed-99104-refund' }],
    });

    inserted += 5;

    // 4. 42 current-week Hotelbeds XML cases vs 15 previous-week PROD-BUG-409
    if (seedCount >= 62) {
      for (let i = 0; i < 42; i++) {
        const ag = SYNTHETIC_AGENCIES[i % 3]; // DXB, LON, SIN
        const id = 100001 + i;
        const createdAt = nowMs - ((i % 6) + 1) * MS_PER_DAY - (i % 12) * MS_PER_HOUR;
        const title = `Hotelbeds XML rate sync timeout #${i + 1}`;
        const desc = 'Hotelbeds XML availability mismatch triggered PROD-BUG-409 during confirmation push.';
        const cls = classifyIntent(title, desc);
        addCuratedTicket({
          id,
          tboh: `TBOH-HBX-${id}`,
          agency: ag.agency,
          region: ag.region,
          hotel: `Partner Property ${i + 1}`,
          title,
          description: desc,
          priority: i < 8 ? 'URGENT' : 'HIGH',
          intent: cls.intent,
          confidence: cls.confidence,
          status: i < 10 ? 'ESCALATED' : 'OPEN',
          queue: 'XML_TECH',
          owner: i < 10 ? 'priya' : (i % 2 === 0 ? 'tariq' : 'elena'),
          contacts: [{ name: `${ag.agency} Desk`, role: 'AGENCY', email: ag.email }],
          lcd: new Date(nowMs + ((i % 10) - 2) * MS_PER_HOUR).toISOString(),
          checkin: new Date(nowMs + ((i % 10) + 4) * MS_PER_HOUR).toISOString(),
          dependencies: ['dmc'],
          theme: 'Hotelbeds XML',
          bug: 'PROD-BUG-409',
          createdAt,
          isDemo: i < 5,
          events: [{ at: new Date(createdAt).toISOString(), text: 'Auto-tagged PROD-BUG-409 from Hotelbeds XML telemetry.', visibility: 'internal' }],
        });
      }

      for (let i = 0; i < 15; i++) {
        const ag = SYNTHETIC_AGENCIES[i % 3];
        const id = 100043 + i;
        const createdAt = nowMs - (8 + (i % 5)) * MS_PER_DAY;
        addCuratedTicket({
          id,
          tboh: `TBOH-HBX-${id}`,
          agency: ag.agency,
          region: ag.region,
          hotel: `Partner Property P${i + 1}`,
          title: `Hotelbeds XML mapping timeout (Prev Week #${i + 1})`,
          description: 'Prior week PROD-BUG-409 XML synchronization error.',
          priority: 'HIGH',
          intent: 'XML_SYNC',
          confidence: 0.93,
          status: 'RESOLVED',
          queue: 'XML_TECH',
          owner: 'elena',
          contacts: [{ name: `${ag.agency} Desk`, role: 'AGENCY', email: ag.email }],
          lcd: new Date(createdAt + 12 * MS_PER_HOUR).toISOString(),
          checkin: new Date(createdAt + 24 * MS_PER_HOUR).toISOString(),
          dependencies: [],
          theme: 'Hotelbeds XML',
          bug: 'PROD-BUG-409',
          createdAt,
          isDemo: false,
        });
      }
      inserted += 57;
    }

    // 5. Bulk synthetic tickets to reach exact seedCount (default 55,000)
    const remaining = Math.max(0, seedCount - inserted);
    const defaultContactsCache = SYNTHETIC_AGENCIES.map((a) =>
      JSON.stringify([{ name: `${a.agency} Desk`, role: 'AGENCY', email: a.email }])
    );

    for (let i = 0; i < remaining; i++) {
      const id = i + 1;
      const agIdx = i % SYNTHETIC_AGENCIES.length;
      const ag = SYNTHETIC_AGENCIES[agIdx];
      const tpl = SYNTHETIC_TEMPLATES[i % SYNTHETIC_TEMPLATES.length];

      // Spread first 1200 across recent 14 days for theme trends, rest across days 15..75
      const ageDays = i < 700 ? (i % 6) + 1 : i < 1200 ? 8 + (i % 5) : 15 + (i % 60);
      const createdAt = nowMs - ageDays * MS_PER_DAY - (i % 20) * MS_PER_HOUR;

      let status = 'CLOSED';
      let slack = 12;
      let sla = 'MET';
      let score = 8;

      if (i % 250 === 0) {
        status = 'OPEN';
        slack = -2;
        sla = 'BREACHED';
        score = 84;
      } else if (i % 150 === 0) {
        status = 'IN_PROGRESS';
        slack = 2.5;
        sla = 'AT_RISK';
        score = 62;
      } else if (i % 90 === 0) {
        status = 'OPEN';
        slack = 16;
        sla = 'ON_TRACK';
        score = 35;
      }

      const lcdOffsetH = status === 'CLOSED' ? -ageDays * 24 + 6 : slack + 2;
      const lcdIso = new Date(nowMs + lcdOffsetH * MS_PER_HOUR).toISOString();
      const checkinIso = new Date(nowMs + (lcdOffsetH + 8) * MS_PER_HOUR).toISOString();
      const owner = OWNERS[i % OWNERS.length];

      insertTicket.run(
        id,
        `TBOH-SYN-${10000 + id}`,
        ag.agency,
        ag.region,
        `${tpl.titlePrefix} #${id}`,
        `${tpl.desc} Booking TBOH-SYN-${10000 + id} (${ag.agency}).`,
        tpl.priority,
        tpl.intent,
        0.88,
        status,
        tpl.queue,
        owner,
        sla === 'BREACHED' ? `SLA breached (${slack}h slack)` : sla === 'AT_RISK' ? `Critical slack ${slack}h` : `${slack}h slack`,
        slack,
        sla,
        score,
        defaultContactsCache[agIdx],
        lcdIso,
        checkinIso,
        '[]',
        tpl.theme,
        null,
        createdAt,
        createdAt,
        0
      );
    }

    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    throw err;
  }
}
