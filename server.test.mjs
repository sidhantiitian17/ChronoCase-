import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import './backend-rules.test.mjs';
import { createServer } from './server.mjs';

async function startTestServer(options = {}) {
  const server = createServer({ dbPath: ':memory:', seedCount: 20, ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    server,
    baseUrl,
    async close() {
      await new Promise((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    },
  };
}

function extractCookie(setCookieHeader) {
  assert.ok(setCookieHeader, 'Expected Set-Cookie header');
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  return raw.split(';')[0];
}

test('Slice 1: server factory binds loopback only and rejects non-loopback host', () => {
  assert.throws(() => createServer({ dbPath: ':memory:', host: '0.0.0.0', seedCount: 0 }), /loopback/i);
});

test('Slice 1: GET / serves public HTML with strict CSP and security headers', async () => {
  const ctx = await startTestServer();
  try {
    const res = await fetch(`${ctx.baseUrl}/`);
    assert.equal(res.status, 200);
    const csp = res.headers.get('content-security-policy');
    assert.ok(csp, 'CSP header must be present');
    assert.match(csp, /default-src\s+'self'/);
    assert.match(csp, /script-src\s+'self'/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    const html = await res.text();
    assert.match(html, /ChronoCase/i);
  } finally {
    await ctx.close();
  }
});

test('Slice 1: POST /api/login sets HttpOnly session cookie, GET /api/state returns session state, and session revocation blocks further access', async () => {
  const ctx = await startTestServer();
  try {
    // Unauthenticated state rejected
    const unauth = await fetch(`${ctx.baseUrl}/api/state`);
    assert.equal(unauth.status, 401);

    // Invalid user rejected
    const badLogin = await fetch(`${ctx.baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ user: 'nobody' }),
    });
    assert.equal(badLogin.status, 401);

    // Valid login sets cookie
    const loginRes = await fetch(`${ctx.baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ user: 'tariq' }),
    });
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.getSetCookie?.() ?? loginRes.headers.get('set-cookie');
    const rawSetCookie = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    assert.match(rawSetCookie, /HttpOnly/i);
    assert.match(rawSetCookie, /SameSite=Strict/i);
    const cookie = extractCookie(setCookie);

    const stateRes = await fetch(`${ctx.baseUrl}/api/state`, {
      headers: { cookie },
    });
    assert.equal(stateRes.status, 200);
    const state = await stateRes.json();
    assert.equal(state.user, 'tariq');
    assert.equal(state.role, 'agent');
    assert.ok(typeof state.csrf === 'string' && state.csrf.length >= 16);
    assert.ok(Array.isArray(state.tickets));
    assert.ok(Array.isArray(state.insights));
    assert.equal(typeof state.stats.total, 'number');

    // Revoke session via POST /api/logout
    const logoutRes = await fetch(`${ctx.baseUrl}/api/logout`, {
      method: 'POST',
      headers: {
        cookie,
        'x-csrf-token': state.csrf,
      },
    });
    assert.equal(logoutRes.status, 200);

    // Revoked session cookie can no longer access /api/state
    const afterRevoke = await fetch(`${ctx.baseUrl}/api/state`, {
      headers: { cookie },
    });
    assert.equal(afterRevoke.status, 401);
  } finally {
    await ctx.close();
  }
});

async function loginAs(baseUrl, user) {
  const res = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  const cookie = extractCookie(res.headers.getSetCookie?.() ?? res.headers.get('set-cookie'));
  return { cookie, csrf: body.csrf, user: body.user, role: body.role };
}

test('Slice 2: seeds 55000 real synthetic tickets across >=3 agencies, curated demo tickets, Q-score order, and 42 vs 15 PROD-BUG-409 insights', async () => {
  const fixedNow = Date.parse('2026-12-14T16:00:00.000Z');
  const ctx = await startTestServer({ seedCount: 55000, now: () => fixedNow });
  try {
    const { cookie } = await loginAs(ctx.baseUrl, 'priya');
    const stateRes = await fetch(`${ctx.baseUrl}/api/state`, { headers: { cookie } });
    assert.equal(stateRes.status, 200);
    const state = await stateRes.json();

    assert.equal(state.user, 'priya');
    assert.equal(state.role, 'em');
    assert.equal(state.stats.total, 55000);
    assert.ok(state.stats.risk > 0);
    assert.ok(state.stats.breached > 0);

    // Verify >= 3 distinct agencies in DB
    const agencyCountRow = ctx.server.db.prepare('SELECT COUNT(DISTINCT agency) AS c FROM tickets').get();
    assert.ok(agencyCountRow.c >= 3, `Expected >=3 agencies, got ${agencyCountRow.c}`);

    // Verify Q-score descending order and uppercase priorities/statuses/regions
    for (let i = 0; i < state.tickets.length; i++) {
      const t = state.tickets[i];
      assert.equal(typeof t.id, 'number');
      assert.equal(t.priority, t.priority.toUpperCase());
      assert.equal(t.status, t.status.toUpperCase());
      assert.equal(t.region, t.region.toUpperCase());
      assert.ok(t.confidence >= 0 && t.confidence <= 1);
      assert.equal(typeof t.slack, 'number');
      assert.ok(Array.isArray(t.events));
      assert.ok(Array.isArray(t.comments));
      assert.ok(Array.isArray(t.threads));
      assert.ok(Array.isArray(t.refunds));
      if (i > 0) {
        assert.ok(state.tickets[i - 1].score >= t.score, 'Tickets must be sorted by Q-score descending');
      }
    }

    // Curated case 1: TBOH-77419 + 2 priors, Al Riyadh refund, dxb
    const tboh77419 = state.tickets.filter((t) => t.tboh === 'TBOH-77419');
    assert.equal(tboh77419.length, 3, 'Expected active TBOH-77419 plus 2 prior tickets');
    const active77419 = tboh77419.find((t) => t.id === 77419);
    assert.ok(active77419);
    assert.equal(active77419.agency, 'DXB');
    assert.equal(active77419.intent, 'REFUND');
    assert.match(active77419.title, /Al Riyadh/i);

    // Curated case 2: 88301 Dubai amendment tariq R104
    const t88301 = state.tickets.find((t) => t.id === 88301);
    assert.ok(t88301);
    assert.equal(t88301.intent, 'AMENDMENT');
    assert.equal(t88301.owner, 'tariq');
    assert.equal(t88301.queue, 'R104');
    assert.match(t88301.title, /Dubai/i);

    // Curated case 3: 99104 slack 3 finance pending, Priya queue
    const t99104 = state.tickets.find((t) => t.id === 99104);
    assert.ok(t99104);
    assert.equal(t99104.slack, 3);
    assert.equal(t99104.status, 'PENDING_FINANCE');
    assert.equal(t99104.queue, 'Priya');
    assert.ok(t99104.refunds.some((r) => r.status === 'PENDING'));

    // Weekly insights: 42 Hotelbeds XML cases vs 15 PROD-BUG-409
    const hotelbeds = state.insights.find((ins) => ins.theme === 'Hotelbeds XML');
    assert.ok(hotelbeds, 'Expected Hotelbeds XML insight');
    assert.equal(hotelbeds.count, 42);
    assert.equal(hotelbeds.previous, 15);
    assert.equal(hotelbeds.bug, 'PROD-BUG-409');
    assert.equal(hotelbeds.ids.length, 42);
  } finally {
    await ctx.close();
  }
});

async function postAction(baseUrl, auth, body, extraHeaders = {}) {
  return fetch(`${baseUrl}/api/action`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: auth.cookie,
      'x-csrf-token': auth.csrf,
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
}

test('Slice 3: agency isolation incl events/comments/insights, RBAC, CSRF, same-origin, verified booking ownership, and semantic fallback', async () => {
  const fixedNow = Date.parse('2026-12-14T16:00:00.000Z');
  const ctx = await startTestServer({ seedCount: 200, now: () => fixedNow });
  try {
    const dxb = await loginAs(ctx.baseUrl, 'dxb');
    const lon = await loginAs(ctx.baseUrl, 'lon');

    // DXB state only includes DXB tickets & hides internal comments
    const dxbState = await (await fetch(`${ctx.baseUrl}/api/state`, { headers: { cookie: dxb.cookie } })).json();
    assert.ok(dxbState.tickets.length > 0);
    assert.ok(dxbState.tickets.every((t) => t.agency === 'DXB'));
    const t77419 = dxbState.tickets.find((t) => t.id === 77419);
    assert.ok(t77419);
    assert.ok(t77419.comments.every((c) => c.kind === 'public'), 'Requester must not see internal comments');

    // LON state only includes LON tickets and never leaks 77419 or 88301
    const lonState = await (await fetch(`${ctx.baseUrl}/api/state`, { headers: { cookie: lon.cookie } })).json();
    assert.ok(lonState.tickets.length > 0);
    assert.ok(lonState.tickets.every((t) => t.agency === 'LON'));
    assert.equal(lonState.tickets.find((t) => t.id === 77419), undefined);
    assert.equal(lonState.tickets.find((t) => t.id === 88301), undefined);
    assert.ok(lonState.stats.total < 200, 'Requester stats must be scoped to own agency');

    // Insights IDs for DXB must only contain DXB ticket IDs
    const dxbHotelbeds = dxbState.insights.find((i) => i.theme === 'Hotelbeds XML');
    if (dxbHotelbeds) {
      assert.equal(dxbHotelbeds.count, 14);
      const nonDxbRow = ctx.server.db
        .prepare(`SELECT COUNT(*) AS c FROM tickets WHERE id IN (${dxbHotelbeds.ids.map(() => '?').join(',')}) AND agency != 'DXB'`)
        .get(...dxbHotelbeds.ids);
      assert.equal(nonDxbRow.c, 0);
    }

    // CSRF validation blocks missing or wrong token
    const noCsrf = await fetch(`${ctx.baseUrl}/api/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: dxb.cookie },
      body: JSON.stringify({ action: 'comment', id: 77419, kind: 'public', text: 'hi' }),
    });
    assert.equal(noCsrf.status, 403);

    // Same-origin enforcement blocks cross-origin Origin header
    const crossOrigin = await postAction(
      ctx.baseUrl,
      dxb,
      { action: 'comment', id: 77419, kind: 'public', text: 'hi' },
      { origin: 'https://attacker.example' }
    );
    assert.equal(crossOrigin.status, 403);

    // Cross-agency action blocked
    const crossAgencyComment = await postAction(ctx.baseUrl, dxb, {
      action: 'comment',
      id: 99104,
      kind: 'public',
      text: 'probing LON ticket',
    });
    assert.equal(crossAgencyComment.status, 403);

    // RBAC: requester cannot post internal comment or claim
    const internalComment = await postAction(ctx.baseUrl, dxb, {
      action: 'comment',
      id: 77419,
      kind: 'internal',
      text: 'secret',
    });
    assert.equal(internalComment.status, 403);

    const claimDenied = await postAction(ctx.baseUrl, dxb, { action: 'claim', id: 77419 });
    assert.equal(claimDenied.status, 403);

    // Verified booking ownership on create
    const unknownBooking = await postAction(ctx.baseUrl, dxb, {
      action: 'create',
      tboh: 'TBOH-NOPE-999',
      title: 'Unknown booking',
      description: 'Should fail',
      priority: 'HIGH',
      lcd: new Date(fixedNow + 10 * 3_600_000).toISOString(),
      checkin: new Date(fixedNow + 20 * 3_600_000).toISOString(),
    });
    assert.equal(unknownBooking.status, 404);

    const wrongAgencyBooking = await postAction(ctx.baseUrl, dxb, {
      action: 'create',
      tboh: 'TBOH-LON-201',
      title: 'Trying LON booking from DXB',
      description: 'Should fail ownership check',
      priority: 'HIGH',
      lcd: new Date(fixedNow + 10 * 3_600_000).toISOString(),
      checkin: new Date(fixedNow + 20 * 3_600_000).toISOString(),
    });
    assert.equal(wrongAgencyBooking.status, 403);

    // Valid create on verified DXB booking with semantic fallback taxonomy
    const validCreate = await postAction(ctx.baseUrl, dxb, {
      action: 'create',
      tboh: 'TBOH-DXB-101',
      title: 'Duplicate charge on Atlantis booking',
      description: 'Please reimburse overcharge before LCD',
      priority: 'urgent',
      intent: 'AUTO',
      lcd: new Date(fixedNow + 8 * 3_600_000).toISOString(),
      checkin: new Date(fixedNow + 14 * 3_600_000).toISOString(),
    });
    assert.equal(validCreate.status, 200);
    const createdJson = await validCreate.json();
    assert.equal(createdJson.ok, true);
    assert.equal(typeof createdJson.id, 'number');

    const reloaded = await (await fetch(`${ctx.baseUrl}/api/state`, { headers: { cookie: dxb.cookie } })).json();
    const createdTicket = reloaded.tickets.find((t) => t.id === createdJson.id);
    assert.ok(createdTicket, 'Created ticket must appear after reloading state');
    assert.equal(createdTicket.agency, 'DXB');
    assert.equal(createdTicket.priority, 'URGENT');
    assert.equal(createdTicket.status, 'OPEN');
    assert.equal(createdTicket.intent, 'REFUND');
    assert.ok(createdTicket.confidence >= 0.85 && createdTicket.confidence <= 1);
  } finally {
    await ctx.close();
  }
});

test('Slice 4: workflow actions (claim, assign, transfer, hold, return, status, intent, escalate, thread/reply pinned CC across transfers, simulate)', async () => {
  const fixedNow = Date.parse('2026-12-14T16:00:00.000Z');
  const ctx = await startTestServer({ seedCount: 200, now: () => fixedNow });
  try {
    const tariq = await loginAs(ctx.baseUrl, 'tariq');
    const elena = await loginAs(ctx.baseUrl, 'elena');
    const priya = await loginAs(ctx.baseUrl, 'priya');

    // claim 77419
    assert.equal((await postAction(ctx.baseUrl, tariq, { action: 'claim', id: 77419 })).status, 200);
    let state = await (await fetch(`${ctx.baseUrl}/api/state`, { headers: { cookie: tariq.cookie } })).json();
    let t77419 = state.tickets.find((t) => t.id === 77419);
    assert.equal(t77419.owner, 'tariq');
    assert.equal(t77419.status, 'IN_PROGRESS');

    // assign to elena (agent); reject assigning to requester 'dxb'
    assert.equal((await postAction(ctx.baseUrl, tariq, { action: 'assign', id: 77419, owner: 'dxb' })).status, 400);
    assert.equal((await postAction(ctx.baseUrl, tariq, { action: 'assign', id: 77419, owner: 'elena' })).status, 200);

    // hold -> return -> status -> intent -> escalate
    assert.equal((await postAction(ctx.baseUrl, tariq, { action: 'hold', id: 77419 })).status, 200);
    state = await (await fetch(`${ctx.baseUrl}/api/state`, { headers: { cookie: tariq.cookie } })).json();
    assert.equal(state.tickets.find((t) => t.id === 77419).status, 'ON_HOLD');
    assert.equal(state.tickets.find((t) => t.id === 77419).sla, 'PAUSED');

    assert.equal((await postAction(ctx.baseUrl, tariq, { action: 'return', id: 77419 })).status, 200);
    assert.equal((await postAction(ctx.baseUrl, tariq, { action: 'status', id: 77419, status: 'in_progress' })).status, 200);
    assert.equal((await postAction(ctx.baseUrl, tariq, { action: 'intent', id: 77419, intent: 'amendment' })).status, 200);
    assert.equal((await postAction(ctx.baseUrl, tariq, { action: 'escalate', id: 77419 })).status, 200);

    // thread + transfer + reply keeps pinned CC across transfers
    const threadRes = await postAction(ctx.baseUrl, tariq, {
      action: 'thread',
      id: 88301,
      to: 'supplier@dubai.example',
      cc: 'pinned-lead@tbo.example,audit@tbo.example',
      text: 'Opening supplier escalation thread',
    });
    assert.equal(threadRes.status, 200);

    state = await (await fetch(`${ctx.baseUrl}/api/state`, { headers: { cookie: tariq.cookie } })).json();
    const t88301 = state.tickets.find((t) => t.id === 88301);
    const createdThread = t88301.threads.find((th) => th.to === 'supplier@dubai.example');
    assert.ok(createdThread);

    // Transfer ticket 88301 to ESCALATIONS queue and priya (EM)
    assert.equal(
      (await postAction(ctx.baseUrl, tariq, { action: 'transfer', id: 88301, queue: 'ESCALATIONS', owner: 'priya' })).status,
      200
    );

    // Priya (EM) replies on the thread without re-specifying cc -> pinned cc must persist!
    assert.equal(
      (await postAction(ctx.baseUrl, priya, {
        action: 'reply',
        id: 88301,
        threadId: createdThread.id,
        text: 'Following up after transfer',
      })).status,
      200
    );

    state = await (await fetch(`${ctx.baseUrl}/api/state`, { headers: { cookie: priya.cookie } })).json();
    const updated88301 = state.tickets.find((t) => t.id === 88301);
    assert.equal(updated88301.queue, 'ESCALATIONS');
    assert.equal(updated88301.owner, 'priya');
    const updatedThread = updated88301.threads.find((th) => th.id === createdThread.id);
    assert.equal(updatedThread.cc, 'pinned-lead@tbo.example,audit@tbo.example');
    assert.equal(updatedThread.messages.length, 2);
    assert.equal(updatedThread.messages[1].cc, 'pinned-lead@tbo.example,audit@tbo.example');
    assert.equal(updatedThread.messages[1].text, 'Following up after transfer');

    // simulate {hours, holiday, available} recalculates slack & SLA using domain.mjs
    // 99104 starts with slack = 3. Advancing +4h with holiday=true & available=false (adds 4h blackout + 2h dmc if not present) -> breached!
    const simRes = await postAction(ctx.baseUrl, priya, {
      action: 'simulate',
      id: 99104,
      hours: 4,
      holiday: true,
      available: false,
    });
    assert.equal(simRes.status, 200);
    state = await (await fetch(`${ctx.baseUrl}/api/state`, { headers: { cookie: priya.cookie } })).json();
    const sim99104 = state.tickets.find((t) => t.id === 99104);
    assert.ok(sim99104.slack <= 0, `Expected breached slack <= 0, got ${sim99104.slack}`);
    assert.equal(sim99104.sla, 'BREACHED');
  } finally {
    await ctx.close();
  }
});

test('Slice 5: idempotent integer refunds, independent finance approver, no duplicate effects, and streaming safe CSV export', async () => {
  const fixedNow = Date.parse('2026-12-14T16:00:00.000Z');
  const ctx = await startTestServer({ seedCount: 55000, now: () => fixedNow });
  try {
    const tariq = await loginAs(ctx.baseUrl, 'tariq');
    const finance = await loginAs(ctx.baseUrl, 'finance');
    const dxb = await loginAs(ctx.baseUrl, 'dxb');
    const vikram = await loginAs(ctx.baseUrl, 'vikram');

    // Reject non-integer / negative refund cents
    assert.equal(
      (await postAction(ctx.baseUrl, tariq, { action: 'refund', id: 77419, cents: 12.5, key: 'k-bad' })).status,
      400
    );
    assert.equal(
      (await postAction(ctx.baseUrl, tariq, { action: 'refund', id: 77419, cents: 0, key: 'k-zero' })).status,
      400
    );

    // Idempotent refund creation with integer cents + key
    const r1 = await postAction(ctx.baseUrl, tariq, {
      action: 'refund',
      id: 77419,
      cents: 85000,
      key: 'idem-77419-1',
    });
    assert.equal(r1.status, 200);

    // Replay same key + same cents -> ok, no duplicate refund row
    const r2 = await postAction(ctx.baseUrl, tariq, {
      action: 'refund',
      id: 77419,
      cents: 85000,
      key: 'idem-77419-1',
    });
    assert.equal(r2.status, 200);

    // Replay same key + different cents -> 409 conflict
    const rConflict = await postAction(ctx.baseUrl, tariq, {
      action: 'refund',
      id: 77419,
      cents: 90000,
      key: 'idem-77419-1',
    });
    assert.equal(rConflict.status, 409);

    let state = await (await fetch(`${ctx.baseUrl}/api/state`, { headers: { cookie: finance.cookie } })).json();
    const t77419 = state.tickets.find((t) => t.id === 77419);
    assert.equal(t77419.refunds.length, 1);
    const refundId = t77419.refunds[0].id;
    assert.equal(t77419.refunds[0].cents, 85000);
    assert.equal(t77419.refunds[0].status, 'PENDING');

    // Non-finance role cannot approve or execute
    assert.equal((await postAction(ctx.baseUrl, tariq, { action: 'approve', id: 77419, refundId })).status, 403);

    // Independent finance approver: finance cannot self-approve a refund finance proposed
    assert.equal(
      (await postAction(ctx.baseUrl, finance, {
        action: 'refund',
        id: 88301,
        cents: 10000,
        key: 'fin-self-1',
      })).status,
      200
    );
    state = await (await fetch(`${ctx.baseUrl}/api/state`, { headers: { cookie: finance.cookie } })).json();
    const selfRefundId = state.tickets.find((t) => t.id === 88301).refunds[0].id;
    assert.equal(
      (await postAction(ctx.baseUrl, finance, { action: 'approve', id: 88301, refundId: selfRefundId })).status,
      403
    );

    // Finance approves and executes tariq's refund on 77419; duplicate execute rejected with zero duplicate effects
    assert.equal((await postAction(ctx.baseUrl, finance, { action: 'approve', id: 77419, refundId })).status, 200);
    const [exec1, exec2] = await Promise.all([
      postAction(ctx.baseUrl, finance, { action: 'execute', id: 77419, refundId }),
      postAction(ctx.baseUrl, finance, { action: 'execute', id: 77419, refundId }),
    ]);
    const execStatuses = [exec1.status, exec2.status].sort();
    assert.deepEqual(execStatuses, [200, 409]);

    const execCountRow = ctx.server.db
      .prepare('SELECT COUNT(*) AS c FROM refund_executions WHERE refund_id = ?')
      .get(refundId);
    assert.equal(execCountRow.c, 1, 'Must have exactly one execution record');

    // CSV formula-injection test: create ticket with formula payload on verified DXB booking
    const formulaRes = await postAction(ctx.baseUrl, dxb, {
      action: 'create',
      tboh: 'TBOH-DXB-102',
      title: '=HYPERLINK("http://evil.example","Click")',
      description: '+SUM(1,2)',
      priority: 'NORMAL',
    });
    assert.equal(formulaRes.status, 200);

    // Unauthenticated export rejected
    assert.equal((await fetch(`${ctx.baseUrl}/api/export`)).status, 401);

    // Full 55000+ formula-safe CSV export for lead role (vikram)
    const fullCsvRes = await fetch(`${ctx.baseUrl}/api/export`, { headers: { cookie: vikram.cookie } });
    assert.equal(fullCsvRes.status, 200);
    assert.match(fullCsvRes.headers.get('content-type'), /text\/csv/);
    assert.match(fullCsvRes.headers.get('content-disposition') || '', /chronocase-export\.csv/);
    const fullCsv = await fullCsvRes.text();
    assert.match(fullCsv, /'=HYPERLINK\(/, 'CSV must neutralize leading = formula');
    assert.match(fullCsv, /'\+SUM\(1,2\)/, 'CSV must neutralize leading + formula');
    const lines = fullCsv.trimEnd().split('\n');
    assert.match(lines[0], /^id,tboh,agency,/);
    assert.equal(lines.length, 55002, 'Header + 55000 seeded + 1 newly created ticket');
  } finally {
    await ctx.close();
  }
});

for (const nonLeadUser of ['dxb', 'lon', 'tariq', 'elena', 'priya', 'finance']) {
  test(`RBAC export: /api/export returns 403 for authenticated non-lead user "${nonLeadUser}"`, async () => {
    const ctx = await startTestServer({ seedCount: 20 });
    try {
      const auth = await loginAs(ctx.baseUrl, nonLeadUser);
      const res = await fetch(`${ctx.baseUrl}/api/export`, {
        headers: { cookie: auth.cookie },
      });
      assert.equal(res.status, 403);
      assert.match(res.headers.get('content-type') || '', /application\/json/);
      const body = await res.json();
      assert.ok(typeof body.error === 'string' && body.error.length > 0);
    } finally {
      await ctx.close();
    }
  });
}

test('Slice 6: durable SQLite persistence across restarts, append-only audit log, path traversal guard, and static frontend assets', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chronocase-test-'));
  const dbPath = path.join(tmpDir, 'durable.sqlite');
  const fixedNow = Date.parse('2026-12-14T16:00:00.000Z');
  let ctx = await startTestServer({ dbPath, seedCount: 100, now: () => fixedNow });
  try {
    // Static assets served with strict CSP
    const jsRes = await fetch(`${ctx.baseUrl}/app.js`);
    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers.get('content-type'), /javascript/);
    assert.match(jsRes.headers.get('content-security-policy'), /script-src\s+'self'/);

    const cssRes = await fetch(`${ctx.baseUrl}/style.css`);
    assert.equal(cssRes.status, 200);
    assert.match(cssRes.headers.get('content-type'), /text\/css/);

    // Traversal blocked
    const travRes = await fetch(`${ctx.baseUrl}/%2e%2e/server.mjs`);
    assert.ok(travRes.status === 403 || travRes.status === 404);

    // Create durable ticket and verify audit log
    const dxb = await loginAs(ctx.baseUrl, 'dxb');
    const createRes = await postAction(ctx.baseUrl, dxb, {
      action: 'create',
      tboh: 'TBOH-DXB-101',
      title: 'Durable persistence check',
      description: 'Hotelbeds XML sync check',
      priority: 'HIGH',
    });
    assert.equal(createRes.status, 200);
    const { id: createdId } = await createRes.json();

    // Restart server on the same SQLite file
    await ctx.close();
    ctx = await startTestServer({ dbPath, seedCount: 100, now: () => fixedNow });

    // Existing session cookie still valid after restart and created ticket is durable
    const stateRes = await fetch(`${ctx.baseUrl}/api/state`, { headers: { cookie: dxb.cookie } });
    assert.equal(stateRes.status, 200);
    const state = await stateRes.json();
    const persisted = state.tickets.find((t) => t.id === createdId);
    assert.ok(persisted, 'Created ticket must persist across SQLite restart');
    assert.equal(persisted.intent, 'XML_SYNC');

    const auditCount = ctx.server.db
      .prepare('SELECT COUNT(*) AS c FROM audit_log WHERE ticket_id = ? AND action = ?')
      .get(createdId, 'create');
    assert.equal(auditCount.c, 1);
  } finally {
    await ctx.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});





