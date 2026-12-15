import { roster, saveShift, blackouts } from './roster.mjs';
import { runInTransaction } from './db.mjs';
import {
  BOOKING_REFUND_CAP_CENTS,
  ROLES,
  authorizeAction,
  classifyIntent,
  evaluateTicketMetrics,
  getUserProfile,
  isAssignableRole,
  normalizePriority,
  normalizeStatus,
  parsePositiveIntId,
  routeNewCase,
  validatePositiveInt,
} from './policy.mjs';

function makeError(status, error) {
  return { status, payload: { error } };
}

function appendEvent(db, ticketId, nowIso, text, visibility = 'public') {
  db.prepare(`INSERT INTO events (ticket_id, at, text, visibility) VALUES (?, ?, ?, ?)`).run(
    ticketId,
    nowIso,
    text,
    visibility
  );
}

function appendAudit(db, session, nowIso, action, ticketId, details) {
  db.prepare(
    `INSERT INTO audit_log (at, actor, role, agency, action, ticket_id, details_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(nowIso, session.user, session.role, session.agency, action, ticketId, JSON.stringify(details || {}));
}

function parseJsonArray(raw) {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseDeadline(value, fallback, label) {
  const chosen = typeof value === 'string' && !value.trim() ? fallback : (value ?? fallback);
  if (typeof chosen !== 'string' || !chosen.trim() || !Number.isFinite(Date.parse(chosen))) {
    throw new RangeError(`Invalid ${label} timestamp`);
  }
  return new Date(Date.parse(chosen)).toISOString();
}

function bookingHistory(db, agency, booking, id) {
  return db.prepare('SELECT agency, tboh AS booking, CAST(id AS TEXT) AS id FROM tickets WHERE agency=? AND tboh=? AND id<>?')
    .all(agency,booking,id);
}

function escalateBreach(db,id,metrics,at) {
  if (!metrics.autoEM) return;
  const changed = db.prepare(`UPDATE tickets SET status='ESCALATED', queue='ESCALATIONS', owner='priya', updated_at=?
    WHERE id=? AND status NOT IN ('CLOSED','RESOLVED','ESCALATED')`).run(Date.parse(at),id);
  if (!changed.changes) return;
  appendEvent(db,id,at,`Auto-escalated to ESCALATIONS (priya) at ${metrics.slack}h slack`,'internal');
  appendAudit(db,{user:'clock',role:'system',agency:null},at,'auto_escalate',id,{slack:metrics.slack});
}

function refreshActive(db,nowMs,rows) {
  const at = new Date(nowMs).toISOString();
  const update = db.prepare('UPDATE tickets SET slack=?,sla=?,score=?,reason=? WHERE id=?');
  for (const row of rows) {
    const history = bookingHistory(db,row.agency,row.tboh,row.id);
    const m = evaluateTicketMetrics({...row,history,blackoutIntervals:blackouts(db,row.region),dependencies:parseJsonArray(row.dependencies_json)},nowMs);
    if (m.slack !== row.slack || m.score !== row.score || m.sla !== row.sla) {
      update.run(m.slack,m.sla,m.score,m.reason,row.id);
      if (m.sla !== row.sla) appendEvent(db,row.id,at,`SLA changed to ${m.sla}`,'internal');
    }
    escalateBreach(db,row.id,m,at);
  }
}

export function tick(db,nowMs) {
  runInTransaction(db,()=>refreshActive(db,nowMs,
    db.prepare("SELECT * FROM tickets WHERE status NOT IN ('RESOLVED','CLOSED')").all()));
}

function handleCreate(db, session, body, nowMs, nowIso) {
  const auth = authorizeAction(session, 'create', null, body);
  if (!auth.ok) return makeError(auth.status, auth.error);

  const tboh = typeof body.tboh === 'string' ? body.tboh.trim().toUpperCase() : '';
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  if (!tboh) return makeError(400, 'Booking reference tboh is required');
  if (!title) return makeError(400, 'Ticket title is required');

  const booking = db.prepare(`SELECT * FROM bookings WHERE tboh = ?`).get(tboh);
  if (!booking) return makeError(404, `Unknown booking reference: ${tboh}`);

  if (session.role === ROLES.REQUESTER && booking.agency !== session.agency) {
    return makeError(403, 'Booking does not belong to your agency');
  }

  let priority;
  let lcd;
  let checkin;
  try {
    priority = normalizePriority(body.priority || 'NORMAL');
    // Never trust requester-supplied lcd or checkin dates over authoritative booking dates.
    if (session.role === ROLES.REQUESTER) {
      lcd = parseDeadline(booking.lcd, booking.lcd, 'lcd');
      checkin = parseDeadline(booking.checkin, booking.checkin, 'checkin');
    } else {
      lcd = parseDeadline(body.lcd, booking.lcd, 'lcd');
      checkin = parseDeadline(body.checkin, booking.checkin, 'checkin');
    }
  } catch (err) {
    return makeError(400, err.message);
  }

  const cls = classifyIntent(title, description, body.intent);
  const dependencies = cls.intent === 'REFUND' ? ['finance'] : [];
  const contacts = [{ name: `${booking.agency} Desk`, role: 'AGENCY', email: `ops@${booking.agency.toLowerCase()}.example` }];

  return runInTransaction(db, () => {
    const row = db.prepare(`SELECT COALESCE(MAX(id), 100000) + 1 AS nextId FROM tickets`).get();
    const id = Number(row.nextId);

    const { owner, queue, routing } = routeNewCase(
      { region: booking.region, priority, intent: cls.intent, agents:roster(db) },
      nowMs
    );
    const metrics = evaluateTicketMetrics(
      {
        id, agency:booking.agency, tboh:booking.tboh,
        blackoutIntervals:blackouts(db,booking.region),
        history:bookingHistory(db,booking.agency,booking.tboh,id),
        lcd,
        checkin,
        priority,
        status: 'OPEN',
        dependencies,
        bug: cls.bug,
        contacts,
      },
      nowMs
    );

    db.prepare(
      `INSERT INTO tickets (
        id, tboh, agency, region, title, description, priority, intent, confidence,
        status, queue, owner, reason, slack, sla, score, contacts_json, lcd, checkin,
        dependencies_json, theme, bug, created_at, updated_at, is_demo
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
    ).run(
      id,
      booking.tboh,
      booking.agency,
      booking.region,
      title,
      description || title,
      priority,
      cls.intent,
      cls.confidence,
      'OPEN',
      queue,
      owner,
      metrics.reason,
      metrics.slack,
      metrics.sla,
      metrics.score,
      JSON.stringify(contacts),
      lcd,
      checkin,
      JSON.stringify(dependencies),
      cls.theme,
      cls.bug,
      nowMs,
      nowMs
    );

    appendEvent(db, id, nowIso, `Case opened for ${booking.tboh} (${cls.intent})`, 'public');
    appendEvent(
      db,
      id,
      nowIso,
      `Routed to ${queue}${owner ? ` (${owner})` : ''} via ${routing.mode} by ${session.user}`,
      'internal'
    );
    appendAudit(db, session, nowIso, 'create', id, {
      tboh: booking.tboh,
      intent: cls.intent,
      priority,
      queue,
      owner,
      routingMode: routing.mode,
    });
    escalateBreach(db,id,metrics,nowIso);
    refreshActive(db,nowMs,db.prepare(`SELECT * FROM tickets WHERE agency=? AND tboh=? AND id<>?
      AND status NOT IN ('CLOSED','RESOLVED')`).all(booking.agency,booking.tboh,id));
    return { status: 200, payload: { ok: true, id } };
  });
}

function updateTicketMetricsAndTouch(db, ticket, overrides, nowMs) {
  const next = { ...ticket, ...overrides };
  const dependencies = parseJsonArray(next.dependencies_json);
  const contacts = parseJsonArray(next.contacts_json);
  const metrics = evaluateTicketMetrics(
    {
      id: next.id, agency:next.agency,tboh:next.tboh,
      blackoutIntervals:blackouts(db,next.region),
      history:bookingHistory(db,next.agency,next.tboh,next.id),
      lcd: next.lcd,
      checkin: next.checkin,
      priority: next.priority,
      status: next.status,
      dependencies,
      bug: next.bug,
      contacts,
    },
    nowMs,
    overrides.simOptions || null
  );
  db.prepare(
    `UPDATE tickets
     SET priority = ?, intent = ?, confidence = ?, status = ?, queue = ?, owner = ?,
         reason = ?, slack = ?, sla = ?, score = ?, updated_at = ?, is_demo = 1
     WHERE id = ?`
  ).run(
    next.priority,
    next.intent,
    next.confidence,
    next.status,
    next.queue,
    next.owner,
    metrics.reason,
    metrics.slack,
    metrics.sla,
    metrics.score,
    nowMs,
    ticket.id
  );
  return metrics;
}

function handleComment(db, session, ticket, body, nowMs, nowIso) {
  const kind = typeof body.kind === 'string' ? body.kind.trim().toLowerCase() : 'public';
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) return makeError(400, 'Comment text is required');

  db.prepare(
    `INSERT INTO comments (ticket_id, author, text, kind, created_at) VALUES (?, ?, ?, ?, ?)`
  ).run(ticket.id, session.user, text, kind, nowMs);

  db.prepare(`UPDATE tickets SET updated_at = ?, is_demo = 1 WHERE id = ?`).run(nowMs, ticket.id);

  if (kind === 'internal') {
    appendEvent(db, ticket.id, nowIso, `Internal note added by ${session.user}`, 'internal');
  } else {
    appendEvent(db, ticket.id, nowIso, `Public comment added by ${session.user}`, 'public');
  }
  appendAudit(db, session, nowIso, 'comment', ticket.id, { kind });
  return { status: 200, payload: { ok: true, id: ticket.id } };
}

function handleClaim(db, session, ticket, nowMs, nowIso) {
  const nextStatus =
    ticket.status === 'OPEN' || ticket.status === 'RETURNED' ? 'IN_PROGRESS' : ticket.status;
  updateTicketMetricsAndTouch(db, ticket, { owner: session.user, status: nextStatus }, nowMs);
  appendEvent(db, ticket.id, nowIso, `Claimed by ${session.user}`, 'internal');
  appendAudit(db, session, nowIso, 'claim', ticket.id, { owner: session.user, status: nextStatus });
  return { status: 200, payload: { ok: true, id: ticket.id } };
}

function handleAssign(db, session, ticket, body, nowMs, nowIso) {
  const profile = getUserProfile(body.owner);
  if (!profile || !isAssignableRole(profile.role)) {
    return makeError(400, 'Owner must be a valid assignable operations user');
  }
  const nextStatus = ticket.status === 'OPEN' ? 'IN_PROGRESS' : ticket.status;
  updateTicketMetricsAndTouch(db, ticket, { owner: profile.user, status: nextStatus }, nowMs);
  appendEvent(db, ticket.id, nowIso, `Assigned to ${profile.user} by ${session.user}`, 'internal');
  appendAudit(db, session, nowIso, 'assign', ticket.id, { owner: profile.user });
  return { status: 200, payload: { ok: true, id: ticket.id } };
}

function handleTransfer(db, session, ticket, body, nowMs, nowIso) {
  const queue = typeof body.queue === 'string' ? body.queue.trim() : '';
  if (!queue) return makeError(400, 'Target queue is required');

  let nextOwner = ticket.owner;
  if (body.owner === null || body.owner === '') {
    nextOwner = null;
  } else if (body.owner !== undefined) {
    const profile = getUserProfile(body.owner);
    if (!profile || !isAssignableRole(profile.role)) {
      return makeError(400, 'Transfer owner must be a valid assignable operations user');
    }
    nextOwner = profile.user;
  }

  updateTicketMetricsAndTouch(db, ticket, { queue, owner: nextOwner }, nowMs);
  appendEvent(
    db,
    ticket.id,
    nowIso,
    `Transferred to queue ${queue}${nextOwner ? ` (owner: ${nextOwner})` : ''} by ${session.user}`,
    'internal'
  );
  appendAudit(db, session, nowIso, 'transfer', ticket.id, { queue, owner: nextOwner });
  return { status: 200, payload: { ok: true, id: ticket.id } };
}

function handleHold(db, session, ticket, nowMs, nowIso) {
  updateTicketMetricsAndTouch(db, ticket, { status: 'ON_HOLD' }, nowMs);
  appendEvent(db, ticket.id, nowIso, `Placed ON_HOLD by ${session.user}`, 'internal');
  appendAudit(db, session, nowIso, 'hold', ticket.id, {});
  return { status: 200, payload: { ok: true, id: ticket.id } };
}

function handleReturn(db, session, ticket, nowMs, nowIso) {
  updateTicketMetricsAndTouch(db, ticket, { status: 'RETURNED' }, nowMs);
  appendEvent(db, ticket.id, nowIso, `Returned to active queue by ${session.user}`, 'internal');
  appendAudit(db, session, nowIso, 'return', ticket.id, {});
  return { status: 200, payload: { ok: true, id: ticket.id } };
}

function handleStatus(db, session, ticket, body, nowMs, nowIso) {
  let status;
  try {
    status = normalizeStatus(body.status);
  } catch (err) {
    return makeError(400, err.message);
  }
  updateTicketMetricsAndTouch(db, ticket, { status }, nowMs);
  appendEvent(db, ticket.id, nowIso, `Status changed to ${status} by ${session.user}`, 'internal');
  appendAudit(db, session, nowIso, 'status', ticket.id, { status });
  return { status: 200, payload: { ok: true, id: ticket.id } };
}

function handleIntent(db, session, ticket, body, nowMs, nowIso) {
  const rawIntent = typeof body.intent === 'string' ? body.intent.trim() : '';
  if (!rawIntent) return makeError(400, 'Intent is required');
  const cls = classifyIntent(ticket.title, ticket.description, rawIntent);
  updateTicketMetricsAndTouch(db, ticket, { intent: cls.intent, confidence: cls.confidence }, nowMs);
  appendEvent(db, ticket.id, nowIso, `Intent updated to ${cls.intent} by ${session.user}`, 'internal');
  appendAudit(db, session, nowIso, 'intent', ticket.id, { intent: cls.intent, confidence: cls.confidence });
  return { status: 200, payload: { ok: true, id: ticket.id } };
}

function handleEscalate(db, session, ticket, nowMs, nowIso) {
  const nextPriority = ticket.priority === 'LOW' || ticket.priority === 'NORMAL' ? 'HIGH' : 'URGENT';
  updateTicketMetricsAndTouch(
    db,
    ticket,
    { status: 'ESCALATED', queue: 'ESCALATIONS', owner: 'priya', priority: nextPriority },
    nowMs
  );
  appendEvent(
    db,
    ticket.id,
    nowIso,
    `Escalated to ESCALATIONS (owner: priya, ${nextPriority}) by ${session.user}`,
    'internal'
  );
  appendAudit(db, session, nowIso, 'escalate', ticket.id, { priority: nextPriority, owner: 'priya', queue: 'ESCALATIONS' });
  return { status: 200, payload: { ok: true, id: ticket.id } };
}

function handleThread(db, session, ticket, body, nowMs, nowIso) {
  const to = typeof body.to === 'string' ? body.to.trim() : '';
  const cc = typeof body.cc === 'string' ? body.cc.trim() : '';
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!to) return makeError(400, 'Recipient (to) is required');
  if (!text) return makeError(400, 'Thread message text is required');

  const res = db
    .prepare(`INSERT INTO threads (ticket_id, to_addr, cc_addr, pinned_cc) VALUES (?, ?, ?, ?)`)
    .run(ticket.id, to, cc, cc);
  const threadId = Number(res.lastInsertRowid);

  db.prepare(
    `INSERT INTO thread_messages (thread_id, ticket_id, text, to_addr, cc_addr, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(threadId, ticket.id, text, to, cc, nowMs);

  db.prepare(`UPDATE tickets SET updated_at = ?, is_demo = 1 WHERE id = ?`).run(nowMs, ticket.id);
  appendEvent(db, ticket.id, nowIso, `Thread #${threadId} opened to ${to} (cc: ${cc || 'none'})`, 'internal');
  appendAudit(db, session, nowIso, 'thread', ticket.id, { threadId, to, cc });
  return { status: 200, payload: { ok: true, id: ticket.id, threadId } };
}

function handleReply(db, session, ticket, body, nowMs, nowIso) {
  let threadId;
  try {
    threadId = parsePositiveIntId(body.threadId, 'threadId');
  } catch (err) {
    return makeError(400, err.message);
  }
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) return makeError(400, 'Reply text is required');

  const thread = db
    .prepare(`SELECT * FROM threads WHERE id = ? AND ticket_id = ?`)
    .get(threadId, ticket.id);
  if (!thread) return makeError(404, `Thread ${threadId} not found on ticket ${ticket.id}`);

  // Keep pinned `to` and `cc` strings strictly unchanged across replies.
  const pinnedTo = thread.to_addr;
  const pinnedCc = thread.pinned_cc || thread.cc_addr;

  db.prepare(
    `INSERT INTO thread_messages (thread_id, ticket_id, text, to_addr, cc_addr, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(thread.id, ticket.id, text, pinnedTo, pinnedCc, nowMs);

  db.prepare(`UPDATE tickets SET updated_at = ?, is_demo = 1 WHERE id = ?`).run(nowMs, ticket.id);
  appendEvent(db, ticket.id, nowIso, `Reply recorded on thread #${thread.id} (to/cc pinned)`, 'internal');
  appendAudit(db, session, nowIso, 'reply', ticket.id, { threadId: thread.id, to: pinnedTo, cc: pinnedCc });
  return { status: 200, payload: { ok: true, id: ticket.id } };
}

function handleSimulate(db, session, ticket, body, nowMs, nowIso) {
  const hours = body.hours === undefined ? 0 : Number(body.hours);
  if (!Number.isFinite(hours) || hours < -720 || hours > 720) {
    return makeError(400, 'Simulation hours must be a finite number between -720 and 720');
  }
  const holiday = Boolean(body.holiday);
  const available = body.available === undefined ? true : Boolean(body.available);
  const simOptions = { hours, holiday, available };

  let metrics = updateTicketMetricsAndTouch(db, ticket, { simOptions }, nowMs);
  const shouldAutoEscalate =
    metrics.autoEM && ticket.status !== 'CLOSED' && ticket.status !== 'RESOLVED';

  if (shouldAutoEscalate) {
    metrics = updateTicketMetricsAndTouch(
      db,
      ticket,
      { status: 'ESCALATED', queue: 'ESCALATIONS', owner: 'priya', simOptions },
      nowMs
    );
    appendEvent(
      db,
      ticket.id,
      nowIso,
      `Auto-escalated to ESCALATIONS (priya) on simulation slack=${metrics.slack}h <= 0.5h`,
      'internal'
    );
  }

  appendEvent(
    db,
    ticket.id,
    nowIso,
    `Simulated +${hours}h (holiday=${holiday}, available=${available}): slack=${metrics.slack}h (${metrics.sla})`,
    'internal'
  );
  appendAudit(db, session, nowIso, 'simulate', ticket.id, {
    hours,
    holiday,
    available,
    slack: metrics.slack,
    sla: metrics.sla,
    score: metrics.score,
    autoEscalated: shouldAutoEscalate,
  });
  return { status: 200, payload: { ok: true, id: ticket.id } };
}

function getBookingRefundTotal(db, tboh) {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(r.cents), 0) AS total
       FROM refunds r
       JOIN tickets t ON t.id = r.ticket_id
       WHERE t.tboh = ? AND r.status IN ('PENDING', 'APPROVED', 'EXECUTED')`
    )
    .get(tboh);
  return Number(row?.total ?? 0);
}

function loadAuthorizedRefund(db, session, ticket, rawRefundId, verb) {
  let refundId;
  try {
    refundId = validatePositiveInt(rawRefundId, 'refundId');
  } catch (err) {
    return { error: makeError(400, err.message) };
  }

  const refund = db
    .prepare(`SELECT * FROM refunds WHERE id = ? AND ticket_id = ?`)
    .get(refundId, ticket.id);
  if (!refund) return { error: makeError(404, `Refund ${refundId} not found on ticket ${ticket.id}`) };

  if (refund.by_user === session.user) {
    return { error: makeError(403, `Independent finance approver required (cannot self-${verb})`) };
  }

  const bookingTotal = getBookingRefundTotal(db, ticket.tboh);
  if (!Number.isSafeInteger(bookingTotal) || bookingTotal > BOOKING_REFUND_CAP_CENTS) {
    return {
      error: makeError(
        409,
        `Booking ${ticket.tboh} refund cap (${BOOKING_REFUND_CAP_CENTS} cents) exceeded: total=${bookingTotal}`
      ),
    };
  }

  return { refund, refundId };
}

function handleRefund(db, session, ticket, body, nowMs, nowIso) {
  let cents;
  try {
    cents = validatePositiveInt(body.cents, 'cents');
  } catch (err) {
    return makeError(400, err.message);
  }
  const key = typeof body.key === 'string' ? body.key.trim() : '';
  if (!key) return makeError(400, 'Idempotency key is required');

  const existing = db
    .prepare(`SELECT id, cents, status FROM refunds WHERE ticket_id = ? AND idempotency_key = ?`)
    .get(ticket.id, key);
  if (existing) {
    if (existing.cents !== cents) {
      return makeError(409, 'Idempotency key already used with different refund cents');
    }
    return { status: 200, payload: { ok: true, id: ticket.id } };
  }

  const existingTotal = getBookingRefundTotal(db, ticket.tboh);
  if (
    !Number.isSafeInteger(existingTotal) ||
    !Number.isSafeInteger(existingTotal + cents) ||
    existingTotal + cents > BOOKING_REFUND_CAP_CENTS
  ) {
    return makeError(
      409,
      `Booking ${ticket.tboh} refund cap (${BOOKING_REFUND_CAP_CENTS} cents) exceeded: existing=${existingTotal}, requested=${cents}`
    );
  }

  db.prepare(
    `INSERT INTO refunds (ticket_id, cents, status, by_user, approved_by, executed_by, idempotency_key, created_at, updated_at)
     VALUES (?, ?, 'PENDING', ?, NULL, NULL, ?, ?, ?)`
  ).run(ticket.id, cents, session.user, key, nowMs, nowMs);

  const nextStatus =
    ticket.status === 'CLOSED' || ticket.status === 'RESOLVED' ? ticket.status : 'PENDING_FINANCE';
  updateTicketMetricsAndTouch(db, ticket, { status: nextStatus }, nowMs);
  appendEvent(db, ticket.id, nowIso, `Refund of ${cents} cents initiated by ${session.user}`, 'internal');
  appendAudit(db, session, nowIso, 'refund', ticket.id, { cents, key });
  return { status: 200, payload: { ok: true, id: ticket.id } };
}

function handleApprove(db, session, ticket, body, nowMs, nowIso) {
  const loaded = loadAuthorizedRefund(db, session, ticket, body.refundId, 'approve');
  if (loaded.error) return loaded.error;
  const { refund, refundId } = loaded;

  const res = db
    .prepare(
      `UPDATE refunds
       SET status = 'APPROVED', approved_by = ?, updated_at = ?
       WHERE id = ? AND ticket_id = ? AND status = 'PENDING'`
    )
    .run(session.user, nowMs, refundId, ticket.id);

  if (res.changes !== 1) {
    return makeError(409, `Refund ${refundId} cannot be approved from status ${refund.status}`);
  }

  db.prepare(`UPDATE tickets SET updated_at = ?, is_demo = 1 WHERE id = ?`).run(nowMs, ticket.id);
  appendEvent(db, ticket.id, nowIso, `Refund #${refundId} (${refund.cents} cents) approved by ${session.user}`, 'internal');
  appendAudit(db, session, nowIso, 'approve', ticket.id, { refundId, cents: refund.cents });
  return { status: 200, payload: { ok: true, id: ticket.id } };
}

function handleExecute(db, session, ticket, body, nowMs, nowIso) {
  const loaded = loadAuthorizedRefund(db, session, ticket, body.refundId, 'execute');
  if (loaded.error) return loaded.error;
  const { refund, refundId } = loaded;

  const res = db
    .prepare(
      `UPDATE refunds
       SET status = 'EXECUTED', executed_by = ?, updated_at = ?
       WHERE id = ? AND ticket_id = ? AND status = 'APPROVED'`
    )
    .run(session.user, nowMs, refundId, ticket.id);

  if (res.changes !== 1) {
    return makeError(409, `Refund ${refundId} cannot be executed from status ${refund.status}`);
  }

  db.prepare(
    `INSERT INTO refund_executions (refund_id, ticket_id, cents, executed_by, executed_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(refundId, ticket.id, refund.cents, session.user, nowMs);

  updateTicketMetricsAndTouch(db, ticket, { status: 'RESOLVED' }, nowMs);
  appendEvent(db, ticket.id, nowIso, `Refund #${refundId} (${refund.cents} cents) executed by ${session.user}`, 'internal');
  appendAudit(db, session, nowIso, 'execute', ticket.id, { refundId, cents: refund.cents });
  return { status: 200, payload: { ok: true, id: ticket.id } };
}

export function executeAction(db, session, body, nowMs = Date.now()) {
  const action = typeof body?.action === 'string' ? body.action.trim().toLowerCase() : '';
  if (!action) return makeError(400, 'Action is required');
  const nowIso = new Date(nowMs).toISOString();

  if (action === 'configure') {
    if (session.role !== ROLES.EM) return makeError(403,'Escalation manager required');
    return runInTransaction(db,()=>{
      if (!saveShift(db,body,nowMs)) return makeError(400,'Invalid agent, hours or capacity');
      const agent = roster(db).find(a=>a.user===body.user);
      if (body.holidayHours !== undefined) {
        refreshActive(db,nowMs,db.prepare("SELECT * FROM tickets WHERE region=? AND status NOT IN ('RESOLVED','CLOSED')").all(agent.region));
      }
      appendAudit(db,session,nowIso,action,null,agent);
      return {status:200,payload:{ok:true}};
    });
  }
  if (action === 'create') {
    return handleCreate(db, session, body, nowMs, nowIso);
  }

  const ticketId = body.id;
  if (!Number.isSafeInteger(ticketId) || ticketId <= 0) {
    return makeError(400, 'Valid numeric ticket id is required');
  }

  return runInTransaction(db, () => {
    const ticket = db.prepare(`SELECT * FROM tickets WHERE id = ?`).get(ticketId);
    if (!ticket) return makeError(404, `Ticket ${ticketId} not found`);

    const auth = authorizeAction(session, action, ticket, body);
    if (!auth.ok) return makeError(auth.status, auth.error);

    switch (action) {
      case 'claim':
        return handleClaim(db, session, ticket, nowMs, nowIso);
      case 'assign':
        return handleAssign(db, session, ticket, body, nowMs, nowIso);
      case 'transfer':
        return handleTransfer(db, session, ticket, body, nowMs, nowIso);
      case 'hold':
        return handleHold(db, session, ticket, nowMs, nowIso);
      case 'return':
        return handleReturn(db, session, ticket, nowMs, nowIso);
      case 'status':
        return handleStatus(db, session, ticket, body, nowMs, nowIso);
      case 'intent':
        return handleIntent(db, session, ticket, body, nowMs, nowIso);
      case 'comment':
        return handleComment(db, session, ticket, body, nowMs, nowIso);
      case 'thread':
        return handleThread(db, session, ticket, body, nowMs, nowIso);
      case 'reply':
        return handleReply(db, session, ticket, body, nowMs, nowIso);
      case 'escalate':
        return handleEscalate(db, session, ticket, nowMs, nowIso);
      case 'simulate':
        return handleSimulate(db, session, ticket, body, nowMs, nowIso);
      case 'refund':
        return handleRefund(db, session, ticket, body, nowMs, nowIso);
      case 'approve':
        return handleApprove(db, session, ticket, body, nowMs, nowIso);
      case 'execute':
        return handleExecute(db, session, ticket, body, nowMs, nowIso);
      default:
        return makeError(400, `Unsupported action: ${action}`);
    }
  });
}
