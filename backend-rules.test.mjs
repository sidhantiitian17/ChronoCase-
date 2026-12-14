import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from './server.mjs';
import { assessCase } from './domain.mjs';

async function startTestServer(options = {}) {
  const server = createServer({ dbPath: ':memory:', seedCount: 200, ...options });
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
  const res = await fetch(`${baseUrl}/api/state`, { headers: { cookie: auth.cookie } });
  assert.equal(res.status, 200);
  return res.json();
}

test('Roles & Lead ONLY export: Elena agent, Priya em, Vikram lead; lead can only export and cannot mutate or be assigned', async () => {
  const fixedNow = Date.parse('2026-12-14T16:00:00.000Z');
  const ctx = await startTestServer({ now: () => fixedNow });
  try {
    const elena = await loginAs(ctx.baseUrl, 'elena');
    const priya = await loginAs(ctx.baseUrl, 'priya');
    const vikram = await loginAs(ctx.baseUrl, 'vikram');
    const tariq = await loginAs(ctx.baseUrl, 'tariq');

    assert.equal(elena.role, 'agent');
    assert.equal(priya.role, 'em');
    assert.equal(vikram.role, 'lead');

    // Lead can read state and export CSV
    const vikramState = await getState(ctx.baseUrl, vikram);
    assert.equal(vikramState.role, 'lead');
    const exportRes = await fetch(`${ctx.baseUrl}/api/export`, { headers: { cookie: vikram.cookie } });
    assert.equal(exportRes.status, 200);
    assert.match(exportRes.headers.get('content-type'), /text\/csv/);

    // Lead CANNOT perform any mutating /api/action
    const leadActions = [
      { action: 'create', tboh: 'TBOH-DXB-101', title: 'Lead test' },
      { action: 'claim', id: 77419 },
      { action: 'assign', id: 77419, owner: 'tariq' },
      { action: 'transfer', id: 77419, queue: 'R104' },
      { action: 'hold', id: 77419 },
      { action: 'return', id: 77419 },
      { action: 'status', id: 77419, status: 'IN_PROGRESS' },
      { action: 'intent', id: 77419, intent: 'REFUND' },
      { action: 'comment', id: 77419, kind: 'public', text: 'hi' },
      { action: 'thread', id: 77419, to: 'x@y.example', text: 'hi' },
      { action: 'escalate', id: 77419 },
      { action: 'simulate', id: 99104, hours: 1 },
      { action: 'refund', id: 77419, cents: 1000, key: 'lead-k1' },
      { action: 'approve', id: 99104, refundId: 1 },
      { action: 'execute', id: 99104, refundId: 1 },
    ];
    for (const payload of leadActions) {
      const res = await postAction(ctx.baseUrl, vikram, payload);
      assert.equal(res.status, 403, `Expected 403 for lead action ${payload.action}, got ${res.status}`);
    }

    // Cannot assign or transfer ownership to lead (vikram)
    const assignLead = await postAction(ctx.baseUrl, tariq, { action: 'assign', id: 77419, owner: 'vikram' });
    assert.equal(assignLead.status, 400);
    const transferLead = await postAction(ctx.baseUrl, tariq, {
      action: 'transfer',
      id: 77419,
      queue: 'L1_OPS',
      owner: 'vikram',
    });
    assert.equal(transferLead.status, 400);
  } finally {
    await ctx.close();
  }
});

test('Escalation rules: escalate assigns priya; only EM can claim escalated tickets', async () => {
  const fixedNow = Date.parse('2026-12-14T16:00:00.000Z');
  const ctx = await startTestServer({ now: () => fixedNow });
  try {
    const tariq = await loginAs(ctx.baseUrl, 'tariq');
    const elena = await loginAs(ctx.baseUrl, 'elena');
    const priya = await loginAs(ctx.baseUrl, 'priya');
    const finance = await loginAs(ctx.baseUrl, 'finance');

    const escRes = await postAction(ctx.baseUrl, tariq, { action: 'escalate', id: 77419 });
    assert.equal(escRes.status, 200);

    let state = await getState(ctx.baseUrl, priya);
    const t77419 = state.tickets.find((t) => t.id === 77419);
    assert.equal(t77419.status, 'ESCALATED');
    assert.equal(t77419.queue, 'ESCALATIONS');
    assert.equal(t77419.owner, 'priya');

    // Non-EM roles cannot claim an escalated ticket
    assert.equal((await postAction(ctx.baseUrl, tariq, { action: 'claim', id: 77419 })).status, 403);
    assert.equal((await postAction(ctx.baseUrl, elena, { action: 'claim', id: 77419 })).status, 403);
    assert.equal((await postAction(ctx.baseUrl, finance, { action: 'claim', id: 77419 })).status, 403);

    // EM (priya) can claim escalated ticket
    assert.equal((await postAction(ctx.baseUrl, priya, { action: 'claim', id: 77419 })).status, 200);
    state = await getState(ctx.baseUrl, priya);
    assert.equal(state.tickets.find((t) => t.id === 77419).owner, 'priya');
  } finally {
    await ctx.close();
  }
});

test('Refund cap: rejects overspending across same booking all tickets incl pending refunds (cap 100000 cents), safe integers, no duplicates', async () => {
  const fixedNow = Date.parse('2026-12-14T16:00:00.000Z');
  const ctx = await startTestServer({ now: () => fixedNow });
  try {
    const tariq = await loginAs(ctx.baseUrl, 'tariq');
    const elena = await loginAs(ctx.baseUrl, 'elena');
    const finance = await loginAs(ctx.baseUrl, 'finance');

    // Unsafe integers rejected
    assert.equal(
      (await postAction(ctx.baseUrl, tariq, {
        action: 'refund',
        id: 77419,
        cents: Number.MAX_SAFE_INTEGER + 1,
        key: 'unsafe-1',
      })).status,
      400
    );
    assert.equal(
      (await postAction(ctx.baseUrl, tariq, {
        action: 'refund',
        id: 77419,
        cents: '5000',
        key: 'str-1',
      })).status,
      400
    );

    // 85000 PENDING on ticket 77419 (booking TBOH-77419)
    assert.equal(
      (await postAction(ctx.baseUrl, tariq, {
        action: 'refund',
        id: 77419,
        cents: 85000,
        key: 'b-77419-1',
      })).status,
      200
    );

    // Idempotent replay of same key+cents still returns 200 without exceeding cap
    assert.equal(
      (await postAction(ctx.baseUrl, tariq, {
        action: 'refund',
        id: 77419,
        cents: 85000,
        key: 'b-77419-1',
      })).status,
      200
    );

    // Attempting 15001 on sibling ticket 77418 (same booking TBOH-77419) exceeds 100000 -> rejected
    const overCap = await postAction(ctx.baseUrl, elena, {
      action: 'refund',
      id: 77418,
      cents: 15001,
      key: 'b-77418-over',
    });
    assert.ok(overCap.status === 400 || overCap.status === 409, `Expected 400/409, got ${overCap.status}`);

    // Exact remaining 15000 on sibling ticket 77417 (same booking TBOH-77419) -> 200
    assert.equal(
      (await postAction(ctx.baseUrl, elena, {
        action: 'refund',
        id: 77417,
        cents: 15000,
        key: 'b-77417-exact',
      })).status,
      200
    );

    // Even 1 more cent on 77418 is rejected
    const overAfterExact = await postAction(ctx.baseUrl, tariq, {
      action: 'refund',
      id: 77418,
      cents: 1,
      key: 'b-77418-one',
    });
    assert.ok(overAfterExact.status === 400 || overAfterExact.status === 409);

    // Seeded 99104 refund respects cap too and can be approved & executed by finance (since priya initiated it)
    const state = await getState(ctx.baseUrl, finance);
    const t99104 = state.tickets.find((t) => t.id === 99104);
    const total99104 = t99104.refunds.reduce((s, r) => s + r.cents, 0);
    assert.ok(total99104 <= 100000, `Expected seeded 99104 refunds <= 100000, got ${total99104}`);
    const seededRefundId = t99104.refunds[0].id;
    assert.equal((await postAction(ctx.baseUrl, finance, { action: 'approve', id: 99104, refundId: seededRefundId })).status, 200);
    assert.equal((await postAction(ctx.baseUrl, finance, { action: 'execute', id: 99104, refundId: seededRefundId })).status, 200);

    // Duplicate approve or execute after execution rejected with 409
    assert.equal((await postAction(ctx.baseUrl, finance, { action: 'approve', id: 99104, refundId: seededRefundId })).status, 409);
    assert.equal((await postAction(ctx.baseUrl, finance, { action: 'execute', id: 99104, refundId: seededRefundId })).status, 409);
  } finally {
    await ctx.close();
  }
});

test('Pinned to/cc strings stay unchanged on reply; requester sees no supplier threads, internal audit events, or supplier contacts', async () => {
  const fixedNow = Date.parse('2026-12-14T16:00:00.000Z');
  const ctx = await startTestServer({ now: () => fixedNow });
  try {
    const dxb = await loginAs(ctx.baseUrl, 'dxb');
    const tariq = await loginAs(ctx.baseUrl, 'tariq');

    const pinnedTo = 'hotel-res@dubai.example';
    const pinnedCc = 'lead@tbo.example, audit@tbo.example';
    const thRes = await postAction(ctx.baseUrl, tariq, {
      action: 'thread',
      id: 88301,
      to: pinnedTo,
      cc: pinnedCc,
      text: 'Initial supplier query',
    });
    assert.equal(thRes.status, 200);
    const { threadId } = await thRes.json();

    // Attempt to alter `to` and `cc` in reply
    const replyRes = await postAction(ctx.baseUrl, tariq, {
      action: 'reply',
      id: 88301,
      threadId: String(threadId),
      to: 'attacker@evil.example',
      cc: 'someone-else@evil.example',
      text: 'Follow up message',
    });
    assert.equal(replyRes.status, 200);

    // Perform internal workflow actions on 77419 (DXB ticket)
    assert.equal((await postAction(ctx.baseUrl, tariq, { action: 'claim', id: 77419 })).status, 200);
    assert.equal((await postAction(ctx.baseUrl, tariq, { action: 'hold', id: 77419 })).status, 200);
    assert.equal((await postAction(ctx.baseUrl, tariq, { action: 'return', id: 77419 })).status, 200);
    assert.equal((await postAction(ctx.baseUrl, tariq, { action: 'simulate', id: 77419, hours: 1 })).status, 200);

    const internalState = await getState(ctx.baseUrl, tariq);
    const t88301Internal = internalState.tickets.find((t) => t.id === 88301);
    const th = t88301Internal.threads.find((x) => x.id === threadId);
    assert.equal(th.to, pinnedTo);
    assert.equal(th.cc, pinnedCc);
    assert.equal(th.messages[1].to, pinnedTo);
    assert.equal(th.messages[1].cc, pinnedCc);

    // Numeric contacts count scoped by role
    const t77419Internal = internalState.tickets.find((t) => t.id === 77419);
    assert.equal(typeof t77419Internal.contacts, 'number');
    assert.equal(t77419Internal.contacts, 2);

    const dxbState = await getState(ctx.baseUrl, dxb);
    const t77419Dxb = dxbState.tickets.find((t) => t.id === 77419);
    assert.equal(typeof t77419Dxb.contacts, 'number');
    assert.equal(t77419Dxb.contacts, 1, 'Requester contacts count must exclude supplier/hotel contacts');
    assert.deepEqual(t77419Dxb.threads, [], 'Requester must not receive supplier threads');
    assert.equal(t77419Dxb.owner, null, 'Requester must not receive internal owner');
    assert.equal(t77419Dxb.queue, null, 'Requester must not receive internal queue');
    for (const ev of t77419Dxb.events) {
      assert.doesNotMatch(ev.text, /Claimed by|Placed ON_HOLD|Returned to active|Simulated/i);
    }

    const t88301Dxb = dxbState.tickets.find((t) => t.id === 88301);
    assert.deepEqual(t88301Dxb.threads, []);
    for (const ev of t88301Dxb.events) {
      assert.doesNotMatch(ev.text, /R104|tariq/i);
    }
  } finally {
    await ctx.close();
  }
});

test('Booking LCD/checkin authority, domain.mjs integration, Tariq UAE rule R104, 99104 3h slack & auto-escalate <= 0.5h, and frontend contract', async () => {
  const fixedNow = Date.parse('2026-12-14T16:00:00.000Z');
  const ctx = await startTestServer({ now: () => fixedNow });
  try {
    const dxb = await loginAs(ctx.baseUrl, 'dxb');
    const tariq = await loginAs(ctx.baseUrl, 'tariq');
    const priya = await loginAs(ctx.baseUrl, 'priya');

    // Requester tries to spoof LCD to 5 minutes from now and uses frontend priority P2 with empty lcd/checkin
    const spoofRes = await postAction(ctx.baseUrl, dxb, {
      action: 'create',
      tboh: 'TBOH-DXB-101',
      title: 'Hotel room amendment',
      description: 'Need extra bed',
      priority: 'P2',
      intent: 'AMENDMENT',
      lcd: new Date(fixedNow + 5 * 60_000).toISOString(),
      checkin: new Date(fixedNow + 10 * 60_000).toISOString(),
    });
    assert.equal(spoofRes.status, 200);
    const { id: createdId } = await spoofRes.json();

    // Frontend blank lcd/checkin with P2 also works
    const blankDatesRes = await postAction(ctx.baseUrl, dxb, {
      action: 'create',
      tboh: 'TBOH-DXB-102',
      title: 'Blank dates from frontend',
      description: '',
      priority: 'P2',
      intent: 'REFUND',
      lcd: '',
      checkin: '',
    });
    assert.equal(blankDatesRes.status, 200);

    const tariqState = await getState(ctx.baseUrl, tariq);
    const created = tariqState.tickets.find((t) => t.id === createdId);
    assert.ok(created);

    // Must use booking LCD (18h) and checkin (24h), NOT requester's 5m spoof!
    assert.equal(created.lcd, new Date(fixedNow + 18 * 3_600_000).toISOString());
    assert.equal(created.checkin, new Date(fixedNow + 24 * 3_600_000).toISOString());

    // Automatic Tariq UAE rule R104 via domain.mjs routing
    assert.equal(created.region, 'UAE');
    assert.equal(created.owner, 'tariq');
    assert.equal(created.queue, 'R104');

    // Metrics match domain.mjs assessCase
    const expected = assessCase(
      {
        id: created.id,
        lcd: created.lcd,
        checkin: created.checkin,
        priority: 'normal',
        dependencies: [],
        tier: 3,
        contacts: created.contacts,
      },
      fixedNow
    );
    assert.equal(created.slack, Number(expected.slack.slackHours.toFixed(2)));
    assert.equal(created.score, Math.round(expected.qscore));

    // Frontend status alias 'HOLD' accepted
    const holdRes = await postAction(ctx.baseUrl, tariq, {
      action: 'status',
      id: createdId,
      status: 'HOLD',
    });
    assert.equal(holdRes.status, 200);

    // 99104 starts with 3h slack; simulating +2.5h brings slack to 0.5h (<= 0.5) -> BREACHED and auto-escalated to priya!
    let priyaState = await getState(ctx.baseUrl, priya);
    const before99104 = priyaState.tickets.find((t) => t.id === 99104);
    assert.equal(before99104.slack, 3);

    const simEdgeRes = await postAction(ctx.baseUrl, priya, {
      action: 'simulate',
      id: 99104,
      hours: 2.5,
      holiday: false,
      available: true,
    });
    assert.equal(simEdgeRes.status, 200);

    priyaState = await getState(ctx.baseUrl, priya);
    const after99104 = priyaState.tickets.find((t) => t.id === 99104);
    assert.equal(after99104.slack, 0.5);
    assert.equal(after99104.sla, 'BREACHED');
    assert.equal(after99104.status, 'ESCALATED');
    assert.equal(after99104.queue, 'ESCALATIONS');
    assert.equal(after99104.owner, 'priya');
  } finally {
    await ctx.close();
  }
});
