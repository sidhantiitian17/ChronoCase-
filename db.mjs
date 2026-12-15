import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { hashToken, generateRandomToken } from './http-utils.mjs';
import { ROLES, countScopedContacts, escapeCsvCell } from './policy.mjs';

const MS_PER_DAY = 86_400_000;
const ACTIVE_TICKET_LIMIT = 60;
const RECENT_EXECUTED_REFUND_LIMIT = 20;

export function openDatabase(dbPath = './chronocase.sqlite') {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS blackouts (region TEXT PRIMARY KEY, start INTEGER, end INTEGER);
    CREATE TABLE IF NOT EXISTS shifts (
      user TEXT PRIMARY KEY, start INTEGER, end INTEGER, available INTEGER, capacity INTEGER
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL,
      agency TEXT,
      csrf_token TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS bookings (
      tboh TEXT PRIMARY KEY,
      agency TEXT NOT NULL,
      region TEXT NOT NULL,
      hotel TEXT NOT NULL,
      lcd TEXT NOT NULL,
      checkin TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tickets (
      id INTEGER PRIMARY KEY,
      tboh TEXT NOT NULL,
      agency TEXT NOT NULL,
      region TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      priority TEXT NOT NULL,
      intent TEXT NOT NULL,
      confidence REAL NOT NULL,
      status TEXT NOT NULL,
      queue TEXT NOT NULL,
      owner TEXT,
      reason TEXT NOT NULL,
      slack REAL NOT NULL,
      sla TEXT NOT NULL,
      score INTEGER NOT NULL,
      contacts_json TEXT NOT NULL,
      lcd TEXT NOT NULL,
      checkin TEXT NOT NULL,
      dependencies_json TEXT NOT NULL,
      theme TEXT NOT NULL,
      bug TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      is_demo INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_tickets_agency_score ON tickets(agency, score DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_tickets_tboh ON tickets(tboh);
    CREATE INDEX IF NOT EXISTS idx_tickets_theme_created ON tickets(theme, created_at);
    CREATE INDEX IF NOT EXISTS idx_tickets_sla ON tickets(sla);
    CREATE INDEX IF NOT EXISTS idx_tickets_demo ON tickets(is_demo, score DESC);

    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id),
      at TEXT NOT NULL,
      text TEXT NOT NULL,
      visibility TEXT NOT NULL DEFAULT 'public'
    );
    CREATE INDEX IF NOT EXISTS idx_events_ticket ON events(ticket_id, id);

    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id),
      author TEXT NOT NULL,
      text TEXT NOT NULL,
      kind TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_comments_ticket ON comments(ticket_id, id);

    CREATE TABLE IF NOT EXISTS threads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id),
      to_addr TEXT NOT NULL,
      cc_addr TEXT NOT NULL,
      pinned_cc TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_threads_ticket ON threads(ticket_id, id);

    CREATE TABLE IF NOT EXISTS thread_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id INTEGER NOT NULL REFERENCES threads(id),
      ticket_id INTEGER NOT NULL REFERENCES tickets(id),
      text TEXT NOT NULL,
      to_addr TEXT NOT NULL,
      cc_addr TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_thread_messages_thread ON thread_messages(thread_id, id);

    CREATE TABLE IF NOT EXISTS refunds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id),
      cents INTEGER NOT NULL CHECK (cents > 0),
      status TEXT NOT NULL,
      by_user TEXT NOT NULL,
      approved_by TEXT,
      executed_by TEXT,
      idempotency_key TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(ticket_id, idempotency_key)
    );
    CREATE INDEX IF NOT EXISTS idx_refunds_ticket ON refunds(ticket_id, id);

    CREATE TABLE IF NOT EXISTS refund_executions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      refund_id INTEGER NOT NULL UNIQUE REFERENCES refunds(id),
      ticket_id INTEGER NOT NULL REFERENCES tickets(id),
      cents INTEGER NOT NULL CHECK (cents > 0),
      executed_by TEXT NOT NULL,
      executed_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      actor TEXT NOT NULL,
      role TEXT NOT NULL,
      agency TEXT,
      action TEXT NOT NULL,
      ticket_id INTEGER,
      details_json TEXT NOT NULL
    );
  `);

  return db;
}

export function runInTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback errors after failure
    }
    throw err;
  }
}

export function createSession(db, userProfile, nowMs = Date.now()) {
  const rawToken = generateRandomToken(32);
  const csrfToken = generateRandomToken(24);
  const tokenHash = hashToken(rawToken);
  const expiresAt = nowMs + 24 * 3_600_000;

  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, role, agency, csrf_token, created_at, expires_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`
  ).run(tokenHash, userProfile.user, userProfile.role, userProfile.agency, csrfToken, nowMs, expiresAt);

  return { rawToken, csrfToken, expiresAt };
}

export function getActiveSession(db, rawToken, nowMs = Date.now()) {
  if (typeof rawToken !== 'string' || !rawToken) return null;
  const tokenHash = hashToken(rawToken);
  const row = db
    .prepare(
      `SELECT user_id, role, agency, csrf_token, expires_at, revoked_at
       FROM sessions
       WHERE token_hash = ?`
    )
    .get(tokenHash);
  if (!row) return null;
  if (row.revoked_at !== null) return null;
  if (row.expires_at <= nowMs) return null;
  return {
    tokenHash,
    user: row.user_id,
    role: row.role,
    agency: row.agency,
    csrf: row.csrf_token,
  };
}

export function revokeSessionByRawToken(db, rawToken, nowMs = Date.now()) {
  if (typeof rawToken !== 'string' || !rawToken) return false;
  const tokenHash = hashToken(rawToken);
  const info = db
    .prepare(`UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL`)
    .run(nowMs, tokenHash);
  return info.changes > 0;
}

function parseJsonSafe(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function hydrateTickets(db, ticketRows, user) {
  if (ticketRows.length === 0) return [];
  const ids = ticketRows.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(',');
  const isRequester = user.role === ROLES.REQUESTER;

  const eventsByTicket = new Map();
  const eventSql = isRequester
    ? `SELECT ticket_id, at, text FROM events WHERE ticket_id IN (${placeholders}) AND visibility = 'public' ORDER BY id ASC`
    : `SELECT ticket_id, at, text FROM events WHERE ticket_id IN (${placeholders}) ORDER BY id ASC`;
  for (const ev of db.prepare(eventSql).all(...ids)) {
    let list = eventsByTicket.get(ev.ticket_id);
    if (!list) {
      list = [];
      eventsByTicket.set(ev.ticket_id, list);
    }
    list.push({ at: ev.at, text: ev.text });
  }

  const commentsByTicket = new Map();
  const commentSql = isRequester
    ? `SELECT ticket_id, author, text, kind FROM comments WHERE ticket_id IN (${placeholders}) AND kind = 'public' ORDER BY id ASC`
    : `SELECT ticket_id, author, text, kind FROM comments WHERE ticket_id IN (${placeholders}) ORDER BY id ASC`;
  for (const c of db.prepare(commentSql).all(...ids)) {
    let list = commentsByTicket.get(c.ticket_id);
    if (!list) {
      list = [];
      commentsByTicket.set(c.ticket_id, list);
    }
    list.push({ author: c.author, text: c.text, kind: c.kind });
  }

  const threadsByTicket = new Map();
  if (!isRequester) {
    const messagesByThread = new Map();
    for (const m of db
      .prepare(
        `SELECT thread_id, text, to_addr, cc_addr FROM thread_messages WHERE ticket_id IN (${placeholders}) ORDER BY id ASC`
      )
      .all(...ids)) {
      let list = messagesByThread.get(m.thread_id);
      if (!list) {
        list = [];
        messagesByThread.set(m.thread_id, list);
      }
      list.push({ text: m.text, to: m.to_addr, cc: m.cc_addr });
    }

    for (const th of db
      .prepare(`SELECT id, ticket_id, to_addr, cc_addr FROM threads WHERE ticket_id IN (${placeholders}) ORDER BY id ASC`)
      .all(...ids)) {
      let list = threadsByTicket.get(th.ticket_id);
      if (!list) {
        list = [];
        threadsByTicket.set(th.ticket_id, list);
      }
      list.push({
        id: th.id,
        to: th.to_addr,
        cc: th.cc_addr,
        messages: messagesByThread.get(th.id) || [],
      });
    }
  }

  const refundsByTicket = new Map();
  for (const r of db
    .prepare(`SELECT id, ticket_id, cents, status, by_user FROM refunds WHERE ticket_id IN (${placeholders}) ORDER BY id ASC`)
    .all(...ids)) {
    let list = refundsByTicket.get(r.ticket_id);
    if (!list) {
      list = [];
      refundsByTicket.set(r.ticket_id, list);
    }
    list.push(
      isRequester
        ? { id: r.id, cents: r.cents, status: r.status }
        : { id: r.id, cents: r.cents, status: r.status, by: r.by_user }
    );
  }

  const touches = db.prepare('SELECT COUNT(*) n FROM tickets WHERE agency=? AND tboh=?');
  return ticketRows.map((row) => ({
    id: row.id,
    tboh: row.tboh,
    agency: row.agency,
    region: row.region,
    title: row.title,
    description: row.description,
    priority: row.priority,
    intent: row.intent,
    confidence: row.confidence,
    status: row.status,
    queue: isRequester ? null : row.queue,
    owner: isRequester ? null : row.owner,
    reason: row.reason,
    slack: row.slack,
    sla: row.sla,
    score: row.score,
    repeatContactCount: touches.get(row.agency,row.tboh).n,
    contacts: countScopedContacts(row.contacts_json, user.role),
    lcd: row.lcd,
    checkin: row.checkin,
    events: eventsByTicket.get(row.id) || [],
    comments: commentsByTicket.get(row.id) || [],
    threads: isRequester ? [] : (threadsByTicket.get(row.id) || []),
    refunds: refundsByTicket.get(row.id) || [],
  }));
}

/**
 * Merge ticket rows into selectedMap without overwriting existing entries,
 * optionally recording each ticket's booking reference for prior lookup.
 */
function addSelectedTickets(selectedMap, tbohSet, rows) {
  for (const row of rows) {
    if (!selectedMap.has(row.id)) {
      selectedMap.set(row.id, row);
    }
    if (tbohSet) {
      tbohSet.add(row.tboh);
    }
  }
}

/**
 * Select active tickets, recent resolved tickets with executed refunds,
 * and closed/resolved booking priors scoped to the user's role/agency.
 */
function selectVisibleTicketRows(db, user, isRequester) {
  const agencyParams = isRequester ? [user.agency] : [];
  const agencyClause = isRequester ? 'agency = ? AND ' : '';
  const aliasedAgencyClause = isRequester ? 't.agency = ? AND ' : '';

  const activeRows = db
    .prepare(
      `SELECT * FROM tickets
       WHERE ${agencyClause}status NOT IN ('CLOSED', 'RESOLVED')
       ORDER BY is_demo DESC, score DESC, updated_at DESC, id DESC
       LIMIT ?`
    )
    .all(...agencyParams, ACTIVE_TICKET_LIMIT);

  // Keep recently executed resolved refunds visible (and include their booking priors)
  // even when no active ticket remains on the same booking.
  const executedRefundRows = db
    .prepare(
      `SELECT t.* FROM tickets t
       WHERE ${aliasedAgencyClause}t.status = 'RESOLVED'
         AND EXISTS (
           SELECT 1 FROM refunds r
           WHERE r.ticket_id = t.id AND r.status = 'EXECUTED'
         )
       ORDER BY t.updated_at DESC, t.id DESC
       LIMIT ?`
    )
    .all(...agencyParams, RECENT_EXECUTED_REFUND_LIMIT);

  const selectedMap = new Map();
  const tbohSet = new Set();
  addSelectedTickets(selectedMap, tbohSet, activeRows);
  addSelectedTickets(selectedMap, tbohSet, executedRefundRows);

  if (tbohSet.size > 0) {
    const tbohs = Array.from(tbohSet);
    const tPlaceholders = tbohs.map(() => '?').join(',');
    const priorRows = db
      .prepare(
        `SELECT * FROM tickets
         WHERE ${agencyClause}tboh IN (${tPlaceholders}) AND status IN ('CLOSED', 'RESOLVED')`
      )
      .all(...agencyParams, ...tbohs);
    addSelectedTickets(selectedMap, null, priorRows);
  }

  return Array.from(selectedMap.values()).sort(
    (a, b) => b.score - a.score || b.updated_at - a.updated_at || b.id - a.id
  );
}

export function getStateForUser(db, user, nowMs = Date.now()) {
  const isRequester = user.role === ROLES.REQUESTER;
  const agencyFilter = isRequester ? 'WHERE agency = ?' : '';
  const agencyParams = isRequester ? [user.agency] : [];

  const statsRow = db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         COALESCE(SUM(CASE WHEN sla = 'AT_RISK' THEN 1 ELSE 0 END), 0) AS risk,
         COALESCE(SUM(CASE WHEN sla = 'BREACHED' THEN 1 ELSE 0 END), 0) AS breached
       FROM tickets
       ${agencyFilter}`
    )
    .get(...agencyParams);

  const curStart = nowMs - 7 * MS_PER_DAY;
  const prevStart = nowMs - 14 * MS_PER_DAY;

  const themeRows = db
    .prepare(
      `SELECT
         theme,
         MAX(bug) AS bug,
         SUM(CASE WHEN created_at >= ? AND created_at <= ? THEN 1 ELSE 0 END) AS count,
         SUM(CASE WHEN created_at >= ? AND created_at < ? THEN 1 ELSE 0 END) AS previous
       FROM tickets
       ${isRequester ? 'WHERE agency = ? AND created_at >= ? AND created_at <= ?' : 'WHERE created_at >= ? AND created_at <= ?'}
       GROUP BY theme
       HAVING count > 0 OR previous > 0
       ORDER BY count DESC, theme ASC`
    )
    .all(
      ...(isRequester
        ? [curStart, nowMs, prevStart, curStart, user.agency, prevStart, nowMs]
        : [curStart, nowMs, prevStart, curStart, prevStart, nowMs])
    );

  const curThemeIdsStmt = isRequester
    ? db.prepare(
        `SELECT id, theme FROM tickets WHERE agency = ? AND created_at >= ? AND created_at <= ? ORDER BY id ASC`
      )
    : db.prepare(`SELECT id, theme FROM tickets WHERE created_at >= ? AND created_at <= ? ORDER BY id ASC`);
  const curIdRows = isRequester
    ? curThemeIdsStmt.all(user.agency, curStart, nowMs)
    : curThemeIdsStmt.all(curStart, nowMs);
  const idsByTheme = new Map();
  for (const r of curIdRows) {
    let list = idsByTheme.get(r.theme);
    if (!list) {
      list = [];
      idsByTheme.set(r.theme, list);
    }
    list.push(r.id);
  }

  const insights = themeRows.map((row) => ({
    theme: row.theme,
    count: Number(row.count || 0),
    previous: Number(row.previous || 0),
    bug: row.bug || null,
    ids: idsByTheme.get(row.theme) || [],
  }));

  const combinedRows = selectVisibleTicketRows(db, user, isRequester);

  return {
    user: user.user,
    role: user.role,
    csrf: user.csrf,
    tickets: hydrateTickets(db, combinedRows, user),
    insights,
    stats: {
      total: Number(statsRow.total || 0),
      risk: Number(statsRow.risk || 0),
      breached: Number(statsRow.breached || 0),
    },
  };
}

const CSV_COLUMNS = [
  'id',
  'tboh',
  'agency',
  'region',
  'title',
  'description',
  'priority',
  'intent',
  'confidence',
  'status',
  'queue',
  'owner',
  'reason',
  'slack',
  'sla',
  'score',
  'lcd',
  'checkin',
  'theme',
  'bug',
];

const REQUESTER_CSV_COLUMNS = [
  'id',
  'tboh',
  'agency',
  'region',
  'title',
  'description',
  'priority',
  'intent',
  'confidence',
  'status',
  'slack',
  'sla',
  'score',
  'lcd',
  'checkin',
  'theme',
];

export async function streamCsvExport(db, user, res) {
  const isRequester = user.role === ROLES.REQUESTER;
  const columns = isRequester ? REQUESTER_CSV_COLUMNS : CSV_COLUMNS;
  const sql = isRequester
    ? `SELECT ${columns.join(', ')} FROM tickets WHERE agency = ? ORDER BY score DESC, id DESC`
    : `SELECT ${columns.join(', ')} FROM tickets ORDER BY score DESC, id DESC`;
  const stmt = db.prepare(sql);
  const iterator = isRequester ? stmt.iterate(user.agency) : stmt.iterate();

  res.write(`${columns.join(',')}\n`);

  let batch = [];
  for (const row of iterator) {
    const line = columns.map((col) => escapeCsvCell(row[col])).join(',');
    batch.push(line);
    if (batch.length >= 500) {
      const ok = res.write(`${batch.join('\n')}\n`);
      batch = [];
      if (!ok) {
        await once(res, 'drain');
      }
    }
  }

  if (batch.length > 0) {
    res.write(`${batch.join('\n')}\n`);
  }
  res.end();
}
