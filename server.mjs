import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  assertLoopbackHost,
  applySecurityHeaders,
  checkSameOrigin,
  formatClearCookie,
  formatSessionCookie,
  parseCookies,
  readJsonBody,
  sendJson,
  serveStaticFile,
  timingSafeEqualStr,
} from './http-utils.mjs';
import { ROLES, getUserProfile } from './policy.mjs';
import {
  createSession,
  getActiveSession,
  getStateForUser,
  openDatabase,
  revokeSessionByRawToken,
  streamCsvExport,
} from './db.mjs';
import { roster } from './roster.mjs';
import { executeAction, tick } from './actions.mjs';
import { seedDatabaseIfEmpty } from './seeder.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SESSION_COOKIE = 'cc_sid';

export function createServer(options = {}) {
  const host = assertLoopbackHost(options.host ?? '127.0.0.1');
  const dbPath = options.dbPath ?? path.join(__dirname, 'chronocase.sqlite');
  const publicDir = options.publicDir ?? path.join(__dirname, 'public');
  const getNow = typeof options.now === 'function' ? options.now : () => Date.now();
  const seedCount = options.seedCount ?? 55000;

  const db = openDatabase(dbPath);
  seedDatabaseIfEmpty(db, { nowMs: getNow(), seedCount });

  const requireSession = (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const rawCookie = cookies[SESSION_COOKIE];
    const session = getActiveSession(db, rawCookie, getNow());
    if (!session) {
      sendJson(res, 401, { error: 'Authentication required' });
      return null;
    }
    return { session, rawCookie };
  };

  const requireAuthenticatedCsrf = (req, res) => {
    if (!checkSameOrigin(req)) {
      sendJson(res, 403, { error: 'Cross-origin request denied' });
      return null;
    }
    const ctx = requireSession(req, res);
    if (!ctx) return null;
    const csrfHeader = req.headers['x-csrf-token'];
    if (!timingSafeEqualStr(String(csrfHeader || ''), ctx.session.csrf)) {
      sendJson(res, 403, { error: 'Invalid CSRF token' });
      return null;
    }
    return ctx;
  };

  const handleLogin = async (req, res) => {
    if (!checkSameOrigin(req)) {
      sendJson(res, 403, { error: 'Cross-origin request denied' });
      return;
    }
    const body = await readJsonBody(req);
    const profile = getUserProfile(body.user);
    if (!profile) {
      sendJson(res, 401, { error: 'Invalid user' });
      return;
    }
    const session = createSession(db, profile, getNow());
    sendJson(
      res,
      200,
      { ok: true, user: profile.user, role: profile.role, csrf: session.csrfToken },
      { 'Set-Cookie': formatSessionCookie(SESSION_COOKIE, session.rawToken) }
    );
  };

  const handleLogout = (req, res) => {
    const ctx = requireAuthenticatedCsrf(req, res);
    if (!ctx) return;
    revokeSessionByRawToken(db, ctx.rawCookie, getNow());
    sendJson(
      res,
      200,
      { ok: true },
      { 'Set-Cookie': formatClearCookie(SESSION_COOKIE) }
    );
  };

  const handleGetState = (req, res) => {
    const ctx = requireSession(req, res);
    if (!ctx) return;
    const state = getStateForUser(db, ctx.session, getNow());
    if (ctx.session.role === ROLES.EM) state.roster = roster(db);
    sendJson(res, 200, state);
  };

  const handleExportCsv = async (req, res) => {
    const ctx = requireSession(req, res);
    if (!ctx) return;
    if (ctx.session.role !== ROLES.LEAD) {
      sendJson(res, 403, { error: 'Only lead role may export CSV' });
      return;
    }
    applySecurityHeaders(res, { isStatic: false });
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="chronocase-export.csv"',
    });
    await streamCsvExport(db, ctx.session, res);
  };

  const handlePostAction = async (req, res) => {
    const ctx = requireAuthenticatedCsrf(req, res);
    if (!ctx) return;
    const body = await readJsonBody(req);
    const result = executeAction(db, ctx.session, body, getNow());
    sendJson(res, result.status, result.payload);
  };

  const routes = new Map([
    ['POST /api/login', handleLogin],
    ['POST /api/logout', handleLogout],
    ['GET /api/state', handleGetState],
    ['GET /api/export', handleExportCsv],
    ['POST /api/action', handlePostAction],
  ]);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || host}`);
      const pathname = url.pathname;
      const method = (req.method || 'GET').toUpperCase();
      const handler = routes.get(`${method} ${pathname}`);

      if (handler) {
        await handler(req, res);
        return;
      }

      if (method === 'GET' && !pathname.startsWith('/api/')) {
        await serveStaticFile(pathname, publicDir, res);
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      const status = err.statusCode || 500;
      const message = status >= 500 ? 'Internal server error' : err.message;
      if (!res.headersSent) {
        sendJson(res, status, { error: message });
      } else {
        res.end();
      }
    }
  });

  server.db = db;
  server.tick = (at=getNow()) => tick(db,at);
  const timer = setInterval(() => {
    try { server.tick(); } catch (err) { console.error('SLA refresh failed',err.code); }
  },30000).unref();
  server.once('close',()=>clearInterval(timer));
  server.on('close', () => {
    try {
      db.close();
    } catch {
      // ignore if already closed
    }
  });

  return server;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.PORT || 3000);
  const host = assertLoopbackHost(process.env.HOST || '127.0.0.1');
  const server = createServer({ host });
  server.listen(port, host, () => {
    console.log(`ChronoCase listening on http://${host}:${port}`);
  });
}
