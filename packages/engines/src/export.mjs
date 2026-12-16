// Uncapped ticket export (problem statement MVP-6, deck: pg-copy-streams).
// Postgres writes CSV with COPY ... TO STDOUT and we pipe it straight to the HTTP response, so memory
// stays flat whatever the row count: no OFFSET paging, no 3K cap, no buffering in Node.
import pg from 'pg';
import copyStreams from 'pg-copy-streams';
import { STATUSES, EXPORT_COLUMNS } from '@chronocase/shared';

const { to: copyTo } = copyStreams;

let pool;
export function getPool(connectionString = process.env.DATABASE_URL) {
  if (!pool) pool = new pg.Pool({ connectionString, max: 4 });
  return pool;
}
export async function closePool() { if (pool) { const p = pool; pool = null; await p.end(); } }

/**
 * Builds the COPY statement. COPY takes no bind parameters, so every filter is validated first
 * (ISO timestamps, known statuses) and then quoted with the driver's literal escaping.
 */
export function exportSql({ from, to, status, organizationId } = {}, escapeLiteral) {
  const where = [];
  // Tenant scope: an organization's export never includes another organization's tickets.
  if (organizationId) where.push(`a."organizationId" = ${escapeLiteral(String(organizationId))}`);
  const ts = v => {
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) throw new Error('invalid timestamp');
    return `${escapeLiteral(d.toISOString())}::timestamptz`;
  };
  if (from) where.push(`t."createdAt" >= ${ts(from)}`);
  if (to) where.push(`t."createdAt" < ${ts(to)}`);
  if (status) {
    const list = String(status).split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
    if (!list.length || list.some(s => !STATUSES.includes(s))) throw new Error('invalid status');
    where.push(`t.status::text IN (${list.map(escapeLiteral).join(', ')})`);
  }
  const cols = [
    't.id', 'bc."bookingRef"', 'a.code', 't.title', 't.status', 't.priority', 't.queue', 't.intent', 't."intentSource"',
    't."slaState"', 't."slackMinutes"', 't.qscore', 'u.name', 't."createdAt"', 't."updatedAt"',
  ].map((c, i) => `${c} AS ${EXPORT_COLUMNS[i]}`);
  return `COPY (SELECT ${cols.join(', ')}
    FROM "Ticket" t
    JOIN "BookingCase" bc ON bc.id = t."bookingCaseId"
    JOIN "Agency" a ON a.id = t."agencyId"
    LEFT JOIN "User" u ON u.id = t."assigneeId"
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY t.id) TO STDOUT WITH (FORMAT csv, HEADER true)`;
}

/**
 * Opens a CSV stream of tickets. The pooled client is released when the stream ends or fails.
 * Returns a Readable stream.
 */
export async function streamTicketsCsv(filters = {}, { pool: p = getPool() } = {}) {
  const client = await p.connect();
  let sql;
  try {
    sql = exportSql(filters, v => client.escapeLiteral(v));
  } catch (err) {
    client.release();
    throw err;
  }
  const stream = client.query(copyTo(sql));
  let released = false;
  const release = err => { if (!released) { released = true; client.release(err); } };
  stream.on('end', () => release());
  stream.on('error', err => release(err));
  stream.on('close', () => release());
  return stream;
}
