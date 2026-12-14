import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from './server.mjs';

async function startTestServer(options = {}) {
  const server = createServer({
    dbPath: ':memory:',
    seedCount: 20,
    host: '127.0.0.1',
    ...options,
  });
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

async function postAction(baseUrl, auth, body) {
  return fetch(`${baseUrl}/api/action`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: auth.cookie,
      'x-csrf-token': auth.csrf,
    },
    body: JSON.stringify(body),
  });
}

async function getState(baseUrl, auth) {
  const res = await fetch(`${baseUrl}/api/state`, {
    headers: { cookie: auth.cookie },
  });
  assert.equal(res.status, 200);
  return res.json();
}

function insertBooking(db, { tboh, agency, region, hotel, nowMs }) {
  const lcd = new Date(nowMs + 24 * 3_600_000).toISOString();
  const checkin = new Date(nowMs + 36 * 3_600_000).toISOString();
  db.prepare(
    `INSERT INTO bookings (tboh, agency, region, hotel, lcd, checkin)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(tboh, agency, region, hotel, lcd, checkin);
}

async function executeRefundOnTicket(baseUrl, initiatorAuth, financeAuth, { id, cents, key, advanceClock }) {
  advanceClock?.();
  const refundRes = await postAction(baseUrl, initiatorAuth, {
    action: 'refund',
    id,
    cents,
    key,
  });
  assert.equal(refundRes.status, 200);

  const stateBeforeApprove = await getState(baseUrl, financeAuth);
  const ticket = stateBeforeApprove.tickets.find((t) => t.id === id);
  assert.ok(ticket, `Expected ticket ${id} in finance state before approval`);
  const targetRefund = ticket.refunds.find((r) => r.status === 'PENDING' && r.cents === cents);
  assert.ok(targetRefund, `Expected PENDING refund (${cents} cents) on ticket ${id}`);

  advanceClock?.();
  const approveRes = await postAction(baseUrl, financeAuth, {
    action: 'approve',
    id,
    refundId: targetRefund.id,
  });
  assert.equal(approveRes.status, 200);

  advanceClock?.();
  const execRes = await postAction(baseUrl, financeAuth, {
    action: 'execute',
    id,
    refundId: targetRefund.id,
  });
  assert.equal(execRes.status, 200);

  return targetRefund.id;
}

async function createAndResolveRefundTicket(baseUrl, initiatorAuth, financeAuth, { tboh, title, cents, key, advanceClock }) {
  const createRes = await postAction(baseUrl, initiatorAuth, {
    action: 'create',
    tboh,
    title,
    description: `Refund case for ${tboh}`,
    priority: 'HIGH',
    intent: 'REFUND',
  });
  assert.equal(createRes.status, 200);
  const { id } = await createRes.json();

  const refundId = await executeRefundOnTicket(baseUrl, initiatorAuth, financeAuth, {
    id,
    cents,
    key,
    advanceClock,
  });

  return { id, refundId };
}

describe('GET /api/state resolved refund history regression suite', () => {
  it('keeps resolved ticket with executed refund and its booking priors when no active ticket shares the booking (77419 journey regression)', async () => {
    let currentNow = Date.parse('2026-12-14T16:00:00.000Z');
    const advanceClock = () => {
      currentNow += 1_000;
    };
    const ctx = await startTestServer({ now: () => currentNow });
    try {
      const tariq = await loginAs(ctx.baseUrl, 'tariq');
      const finance = await loginAs(ctx.baseUrl, 'finance');

      await executeRefundOnTicket(ctx.baseUrl, tariq, finance, {
        id: 77419,
        cents: 85000,
        key: 'hist-77419-1',
        advanceClock,
      });

      // TBOH-77419 now has zero active tickets (77417 CLOSED, 77418 RESOLVED, 77419 RESOLVED).
      // GET /api/state must still return 77419 with EXECUTED refund AND its prior tickets 77417, 77418.
      const state = await getState(ctx.baseUrl, finance);
      const t77419After = state.tickets.find((t) => t.id === 77419);
      assert.ok(t77419After, 'Resolved ticket 77419 with executed refund must remain in GET /api/state');
      assert.equal(t77419After.status, 'RESOLVED');
      assert.equal(t77419After.refunds.length, 1);
      assert.equal(t77419After.refunds[0].status, 'EXECUTED');
      assert.equal(t77419After.refunds[0].cents, 85000);

      const lineageIds = state.tickets
        .filter((t) => t.tboh === 'TBOH-77419')
        .map((t) => t.id)
        .sort((a, b) => a - b);
      assert.deepEqual(lineageIds, [77417, 77418, 77419]);
    } finally {
      await ctx.close();
    }
  });

  it('includes only the most recent 20 resolved tickets with executed refunds, deduplicates multi-refund tickets, and excludes non-executed resolved tickets', async () => {
    let currentNow = Date.parse('2026-12-14T16:00:00.000Z');
    const advanceClock = () => {
      currentNow += 1_000;
    };
    const ctx = await startTestServer({ now: () => currentNow });
    try {
      const tariq = await loginAs(ctx.baseUrl, 'tariq');
      const finance = await loginAs(ctx.baseUrl, 'finance');

      const resolvedIds = [];
      for (let i = 1; i <= 25; i++) {
        const tboh = `TBOH-HIST-${String(i).padStart(3, '0')}`;
        insertBooking(ctx.server.db, {
          tboh,
          agency: 'DXB',
          region: 'UAE',
          hotel: `History Hotel ${i}`,
          nowMs: currentNow,
        });
        const { id } = await createAndResolveRefundTicket(ctx.baseUrl, tariq, finance, {
          tboh,
          title: `Executed Refund #${i}`,
          cents: 5000 + i,
          key: `hist-exec-${i}`,
          advanceClock,
        });
        // Execute a second refund on the newest ticket to ensure it appears once with both refunds.
        if (i === 25) {
          await executeRefundOnTicket(ctx.baseUrl, tariq, finance, {
            id,
            cents: 1500,
            key: `hist-exec-${i}-second`,
            advanceClock,
          });
        }
        resolvedIds.push(id);
      }

      // Create one resolved ticket with only a PENDING (non-executed) refund on its own booking.
      const pendingTboh = 'TBOH-HIST-PEND';
      insertBooking(ctx.server.db, {
        tboh: pendingTboh,
        agency: 'DXB',
        region: 'UAE',
        hotel: 'Pending Only Hotel',
        nowMs: currentNow,
      });
      advanceClock();
      const pendingCreate = await (await postAction(ctx.baseUrl, tariq, {
        action: 'create',
        tboh: pendingTboh,
        title: 'Resolved without executed refund',
        priority: 'NORMAL',
        intent: 'REFUND',
      })).json();
      assert.equal(
        (await postAction(ctx.baseUrl, tariq, {
          action: 'refund',
          id: pendingCreate.id,
          cents: 2500,
          key: 'hist-pending-only',
        })).status,
        200
      );
      assert.equal(
        (await postAction(ctx.baseUrl, tariq, {
          action: 'status',
          id: pendingCreate.id,
          status: 'RESOLVED',
        })).status,
        200
      );

      const state = await getState(ctx.baseUrl, finance);
      const returnedIds = new Set(state.tickets.map((t) => t.id));

      // Oldest 5 executed-refund resolved tickets must be excluded; most recent 20 must be present.
      for (const oldId of resolvedIds.slice(0, 5)) {
        assert.equal(returnedIds.has(oldId), false, `Older resolved ticket ${oldId} should be outside top 20`);
      }
      for (const recentId of resolvedIds.slice(5)) {
        assert.equal(returnedIds.has(recentId), true, `Recent resolved ticket ${recentId} must be included`);
      }

      // Multi-refund resolved ticket appears exactly once with both executed refunds.
      const multiRefundMatches = state.tickets.filter((t) => t.id === resolvedIds[24]);
      assert.equal(multiRefundMatches.length, 1);
      assert.equal(multiRefundMatches[0].refunds.length, 2);
      assert.ok(multiRefundMatches[0].refunds.every((r) => r.status === 'EXECUTED'));

      // Resolved ticket with only a PENDING refund (and no active booking sibling) must not be included.
      assert.equal(returnedIds.has(pendingCreate.id), false);
    } finally {
      await ctx.close();
    }
  });

  it('respects agency filter before limit 20 and strips all internal data for requester role', async () => {
    let currentNow = Date.parse('2026-12-14T16:00:00.000Z');
    const advanceClock = () => {
      currentNow += 1_000;
    };
    const ctx = await startTestServer({ now: () => currentNow });
    try {
      const tariq = await loginAs(ctx.baseUrl, 'tariq');
      const finance = await loginAs(ctx.baseUrl, 'finance');
      const dxb = await loginAs(ctx.baseUrl, 'dxb');
      const lon = await loginAs(ctx.baseUrl, 'lon');

      // 1. Resolve 77419 (DXB) with an executed refund first (older timestamp).
      await executeRefundOnTicket(ctx.baseUrl, tariq, finance, {
        id: 77419,
        cents: 85000,
        key: 'req-77419-1',
        advanceClock,
      });

      // 2. Create and resolve 21 newer LON executed-refund tickets so a naive global LIMIT 20
      //    would evict DXB's 77419 if agency filtering were applied after LIMIT 20.
      const lonResolvedIds = [];
      for (let i = 1; i <= 21; i++) {
        const tboh = `TBOH-LON-HIST-${i}`;
        insertBooking(ctx.server.db, {
          tboh,
          agency: 'LON',
          region: 'UK',
          hotel: `London Hotel ${i}`,
          nowMs: currentNow,
        });
        const { id } = await createAndResolveRefundTicket(ctx.baseUrl, tariq, finance, {
          tboh,
          title: `LON Executed Refund #${i}`,
          cents: 3000 + i,
          key: `lon-exec-${i}`,
          advanceClock,
        });
        lonResolvedIds.push(id);
      }

      // DXB requester sees DXB's 77419 (plus priors 77417, 77418), never LON tickets, and zero internal data.
      const dxbState = await getState(ctx.baseUrl, dxb);
      assert.ok(dxbState.tickets.every((t) => t.agency === 'DXB'));
      for (const lonId of lonResolvedIds) {
        assert.equal(dxbState.tickets.find((t) => t.id === lonId), undefined);
      }

      const dxb77419 = dxbState.tickets.find((t) => t.id === 77419);
      assert.ok(dxb77419, 'DXB requester must still receive DXB resolved ticket 77419');
      assert.equal(dxb77419.status, 'RESOLVED');
      assert.equal(dxb77419.queue, null);
      assert.equal(dxb77419.owner, null);
      assert.deepEqual(dxb77419.threads, []);
      assert.equal(dxb77419.contacts, 1, 'Supplier/hotel contacts must remain hidden from requester');
      assert.ok(dxb77419.comments.every((c) => c.kind === 'public'));
      assert.equal(
        dxb77419.comments.some((c) => /supplier folio confirms double capture/i.test(c.text)),
        false
      );
      assert.equal(
        dxb77419.events.some((e) => /executed by|approved by|initiated by/i.test(e.text)),
        false,
        'Internal refund lifecycle events must not leak to requester'
      );
      assert.equal(dxb77419.refunds.length, 1);
      assert.equal(dxb77419.refunds[0].status, 'EXECUTED');
      assert.equal(dxb77419.refunds[0].cents, 85000);
      assert.equal('by' in dxb77419.refunds[0], false, 'Requester refund object must not expose internal user');

      // LON requester sees the 20 most recent LON executed-refund tickets, never DXB 77419.
      const lonState = await getState(ctx.baseUrl, lon);
      assert.ok(lonState.tickets.every((t) => t.agency === 'LON'));
      assert.equal(lonState.tickets.find((t) => t.id === 77419), undefined);
      assert.equal(lonState.tickets.find((t) => t.id === lonResolvedIds[0]), undefined);
      for (const recentLonId of lonResolvedIds.slice(1)) {
        const t = lonState.tickets.find((row) => row.id === recentLonId);
        assert.ok(t, `LON requester must see recent LON resolved refund ticket ${recentLonId}`);
        assert.equal(t.queue, null);
        assert.equal(t.owner, null);
        assert.deepEqual(t.threads, []);
        assert.equal('by' in t.refunds[0], false);
      }
    } finally {
      await ctx.close();
    }
  });
});
