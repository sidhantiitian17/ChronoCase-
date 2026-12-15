import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from './server.mjs';

const SEED_COUNT = 55000;
const SUITE_TIMEOUT_MS = 120_000;

/**
 * Start an in-memory ChronoCase server bound strictly to loopback on an ephemeral port.
 */
async function startTestServer(seedCount = SEED_COUNT) {
  const server = createServer({
    dbPath: ':memory:',
    seedCount,
    host: '127.0.0.1',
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

/**
 * Launch Chromium via dynamic Playwright import, honoring process.env.CHROME_PATH when set.
 */
async function launchChromium() {
  const { chromium } = await import('playwright');
  const launchOptions = { headless: true };
  if (process.env.CHROME_PATH) {
    launchOptions.executablePath = process.env.CHROME_PATH;
  }
  return chromium.launch(launchOptions);
}

/**
 * Read a Playwright Download stream completely as UTF-8 text.
 */
async function readDownloadText(download) {
  const stream = await download.createReadStream();
  assert.ok(stream, 'Expected readable stream from Playwright download');
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Cohesive UI page-object helpers encapsulating ChronoCase DOM selectors and wait invariants.
 */
function createUiHelpers(page) {
  async function waitForBannerText(selector, expectedPattern) {
    const banner = page.locator(selector);
    await banner.waitFor({ state: 'visible' });
    await page.waitForFunction(
      ({ sel, patternSource, patternFlags }) => {
        const el = document.querySelector(sel);
        if (!el || el.hidden) return false;
        const re = new RegExp(patternSource, patternFlags);
        return re.test(el.textContent || '');
      },
      {
        sel: selector,
        patternSource: expectedPattern.source,
        patternFlags: expectedPattern.flags,
      }
    );
  }

  async function loginViaGate(user) {
    await page.locator('#login-gate').waitFor({ state: 'visible' });
    await page.locator(`[data-login-user="${user}"]`).click();
    await page.locator('#login-gate').waitFor({ state: 'hidden' });
    await page.waitForFunction(
      (expected) => document.querySelector('#current-user')?.textContent?.trim() === expected,
      user
    );
    await waitForBannerText('#status-banner', new RegExp(`Signed in as ${user}`, 'i'));
  }

  async function switchUser(user) {
    await page.selectOption('#role-switcher', user);
    await page.locator('#switch-user-btn').click();
    await page.waitForFunction(
      (expected) => document.querySelector('#current-user')?.textContent?.trim() === expected,
      user
    );
    await waitForBannerText('#status-banner', new RegExp(`Signed in as ${user}`, 'i'));
  }

  async function selectView(view) {
    await page.locator(`[data-view="${view}"]`).click();
    await page.waitForFunction(
      (expectedView) =>
        document.querySelector(`[data-view="${expectedView}"]`)?.classList.contains('is-active'),
      view
    );
  }

  async function searchQueue(query) {
    const input = page.locator('#filter-q');
    await input.fill(query);
  }

  async function resetFilters() {
    await page.locator('#clear-filters-btn').click();
  }

  async function openTicketDrawer(ticketId) {
    const rowFirstCell = page.locator(`[data-ticket-row-id="${ticketId}"] td`).first();
    await rowFirstCell.waitFor({ state: 'visible' });
    await rowFirstCell.click();
    await page.locator('#detail-drawer').waitFor({ state: 'visible' });
    await page.waitForFunction(
      (id) => (document.querySelector('#drawer-kicker')?.textContent || '').includes(`#${id}`),
      ticketId
    );
  }

  async function closeDrawer() {
    await page.locator('#close-drawer-btn').click();
    await page.locator('#detail-drawer').waitFor({ state: 'hidden' });
  }

  async function waitForDrawerText(pattern) {
    await page.waitForFunction(
      ({ source, flags }) => {
        const body = document.querySelector('#drawer-body');
        if (!body) return false;
        return new RegExp(source, flags).test(body.textContent || '');
      },
      { source: pattern.source, flags: pattern.flags }
    );
  }

  async function getStatTotal() {
    const text = await page.locator('#stat-total').textContent();
    return Number((text || '').trim());
  }

  return {
    loginViaGate,
    switchUser,
    selectView,
    searchQueue,
    resetFilters,
    openTicketDrawer,
    closeDrawer,
    waitForBannerText,
    waitForDrawerText,
    getStatTotal,
  };
}

describe('ChronoCase browser regression journeys', { timeout: SUITE_TIMEOUT_MS }, () => {
  let ctx;
  let browser;
  let browserContext;
  let page;
  let ui;
  const pageErrors = [];
  let createdTicketsCount = 0;

  before(async () => {
    ctx = await startTestServer(SEED_COUNT);
    browser = await launchChromium();
    browserContext = await browser.newContext({ acceptDownloads: true });
    page = await browserContext.newPage();
    page.setDefaultTimeout(3000);
    page.on('pageerror', (err) => {
      pageErrors.push(err);
    });
    ui = createUiHelpers(page);
    await page.goto(ctx.baseUrl, { waitUntil: 'networkidle' });
  });

  after(async () => {
    try {
      assert.equal(
        pageErrors.length,
        0,
        `Unexpected uncaught page errors: ${pageErrors.map((e) => e.message).join('; ')}`
      );
    } finally {
      if (browserContext) await browserContext.close().catch(() => {});
      if (browser) await browser.close().catch(() => {});
      if (ctx) await ctx.close().catch(() => {});
    }
  });

  it('Journey 1: dxb verifies TBOH-77419 3-ticket lineage, agency isolation, public comment, ticket creation, and tariq initiates refund', async () => {
    await ui.loginViaGate('dxb');
    assert.equal((await page.locator('#current-role').textContent()).trim(), 'requester');

    const dxbTotalBefore = await ui.getStatTotal();
    assert.ok(dxbTotalBefore > 0 && dxbTotalBefore < SEED_COUNT, 'DXB requester stats must be agency-scoped');

    // Cross-agency LON ticket 99104 must not appear for DXB
    assert.equal(await page.locator('[data-ticket-row-id="99104"]').count(), 0);

    // Linked & Priors view shows TBOH-77419 with 3 linked tickets (active 77419 + 2 priors 77417, 77418)
    await ui.selectView('linked');
    const outletText = await page.locator('#view-outlet').textContent();
    assert.match(outletText, /TBOH-77419/);
    assert.match(outletText, /3 case\(s\)/);
    assert.equal(await page.locator('[data-ticket-row-id="77417"]').count(), 1);
    assert.equal(await page.locator('[data-ticket-row-id="77418"]').count(), 1);
    assert.equal(await page.locator('[data-ticket-row-id="77419"]').count(), 1);

    // Open 77419: public comment visible, internal comment hidden
    await ui.openTicketDrawer(77419);
    const drawerText = await page.locator('#drawer-body').textContent();
    assert.match(drawerText, /Al Riyadh Grand Hotel|duplicate card settlement/i);
    assert.match(drawerText, /Please refund duplicate debit of 850\.00 USD on TBOH-77419/);
    assert.doesNotMatch(drawerText, /supplier folio confirms double capture/);

    // Post public comment as dxb
    await page.selectOption('#action-comment-kind', 'public');
    await page.locator('#action-comment-text').fill('DXB agency confirms guest awaits refund');
    await page.locator('#action-comment-form button[type="submit"]').click();
    await ui.waitForBannerText('#status-banner', /Comment posted/i);
    await ui.waitForDrawerText(/DXB agency confirms guest awaits refund/);
    await ui.closeDrawer();

    // Create a new DXB refund ticket on verified booking TBOH-DXB-101
    await page.locator('#open-create-btn').click();
    await page.locator('#create-drawer').waitFor({ state: 'visible' });
    await page.locator('#create-tboh').fill('TBOH-DXB-101');
    await page.locator('#create-title-input').fill('Atlantis duplicate capture refund');
    await page.locator('#create-description').fill('Please reimburse duplicate charge before LCD');

    const priorityValues = await page.$$eval('#create-priority option', (opts) =>
      opts.map((o) => o.value)
    );
    const chosenPriority = priorityValues.includes('URGENT')
      ? 'URGENT'
      : priorityValues.includes('HIGH')
        ? 'HIGH'
        : priorityValues[0];
    await page.selectOption('#create-priority', chosenPriority);
    await page.selectOption('#create-intent', 'REFUND');
    await page.locator('#create-lcd').fill(new Date(Date.now() + 8 * 3_600_000).toISOString());
    await page.locator('#create-checkin').fill(new Date(Date.now() + 16 * 3_600_000).toISOString());
    await page.locator('#create-ticket-form button[type="submit"]').click();
    await ui.waitForBannerText('#status-banner', /Ticket created/i);
    await page.locator('#create-drawer').waitFor({ state: 'hidden' });
    createdTicketsCount += 1;

    const dxbTotalAfter = await ui.getStatTotal();
    assert.equal(dxbTotalAfter, dxbTotalBefore + 1);

    // Switch to tariq (agent) and initiate idempotent refund on TBOH-77419 (#77419)
    await ui.switchUser('tariq');
    await ui.selectView('triage');
    await ui.searchQueue('77419');
    await ui.openTicketDrawer(77419);
    await page.locator('#action-refund-cents').fill('85000');
    await page.locator('#action-refund-key').fill('ui-refund-77419-1');
    await page.locator('#action-refund-form button[type="submit"]').click();
    await ui.waitForBannerText('#status-banner', /Refund requested/i);
    await ui.waitForDrawerText(/\$850\.00/);
    await ui.waitForDrawerText(/PENDING_FINANCE/);
    await ui.closeDrawer();
    await ui.resetFilters();
  });

  it('Journey 2: tariq holds and returns 88301, starts pinned-CC thread, transfers to elena, and elena replies preserving CC', async () => {
    await ui.selectView('my');
    await ui.openTicketDrawer(88301);

    // Hold -> ON_HOLD / PAUSED
    await page.locator('[data-ticket-action="hold"]').click();
    await ui.waitForBannerText('#status-banner', /Action hold executed/i);
    await ui.waitForDrawerText(/ON_HOLD/);
    await ui.waitForDrawerText(/PAUSED/);

    // Return -> RETURNED
    await page.locator('[data-ticket-action="return"]').click();
    await ui.waitForBannerText('#status-banner', /Action return executed/i);
    await ui.waitForDrawerText(/RETURNED/);

    // Start email thread with pinned CC list
    await page.locator('#action-thread-to').fill('supplier@dubai.example');
    await page.locator('#action-thread-cc').fill('pinned-lead@tbo.example,audit@tbo.example');
    await page.locator('#action-thread-text').fill('Opening supplier thread for 88301');
    await page.locator('#action-thread-form button[type="submit"]').click();
    await ui.waitForBannerText('#status-banner', /Thread started/i);
    await ui.waitForDrawerText(/supplier@dubai\.example/);
    await ui.waitForDrawerText(/pinned-lead@tbo\.example,audit@tbo\.example/);

    // Transfer ticket 88301 to ESCALATIONS queue and elena
    await page.locator('#action-transfer-queue').fill('ESCALATIONS');
    await page.selectOption('#action-transfer-owner', 'elena');
    await page.locator('#action-transfer-form button[type="submit"]').click();
    await ui.waitForBannerText('#status-banner', /Transferred to ESCALATIONS/i);
    await ui.waitForDrawerText(/ESCALATIONS/);
    await ui.waitForDrawerText(/elena/);
    await ui.closeDrawer();

    // Switch to elena, open 88301 from My Queue, reply without re-entering CC, and verify pinned CC persists
    await ui.switchUser('elena');
    await ui.selectView('my');
    await ui.openTicketDrawer(88301);

    const targetThreadCard = page
      .locator('.thread-card', { hasText: 'supplier@dubai.example' })
      .first();
    await targetThreadCard.waitFor({ state: 'visible' });
    await targetThreadCard.locator('input[name="text"]').fill('Elena follow-up after transfer');
    await targetThreadCard.locator('button[type="submit"]').click();

    await ui.waitForBannerText('#status-banner', /Reply sent/i);
    await ui.waitForDrawerText(/Elena follow-up after transfer/);

    const updatedCardText = await targetThreadCard.textContent();
    assert.match(updatedCardText, /Cc:\s*pinned-lead@tbo\.example,audit@tbo\.example/);
    assert.match(updatedCardText, /Opening supplier thread for 88301/);
    assert.match(updatedCardText, /Elena follow-up after transfer/);
    await ui.closeDrawer();
  });

  it('Journey 3: 99104 is escalated and claimed by priya', async () => {
    await ui.selectView('triage');
    await ui.searchQueue('99104');
    await ui.openTicketDrawer(99104);

    // Escalate 99104
    await page.locator('[data-ticket-action="escalate"]').click();
    await ui.waitForBannerText('#status-banner', /Action escalate executed/i);
    await ui.waitForDrawerText(/ESCALATED/);
    await ui.waitForDrawerText(/ESCALATIONS/);
    await ui.waitForDrawerText(/URGENT/);
    await ui.closeDrawer();

    // Switch to priya and claim 99104 via quick Claim button in table
    await ui.switchUser('priya');
    await ui.selectView('triage');
    await ui.searchQueue('99104');

    const claimBtn = page.locator('[data-quick-claim-id="99104"]');
    await claimBtn.waitFor({ state: 'visible' });
    await claimBtn.click();
    await ui.waitForBannerText('#status-banner', /Ticket claimed/i);

    await ui.openTicketDrawer(99104);
    await ui.waitForDrawerText(/priya/);
    await ui.waitForDrawerText(/ESCALATED/);
    await ui.waitForDrawerText(/URGENT/);
    await ui.closeDrawer();
    await ui.resetFilters();
  });

  it('Journey 4: vikram checks Lead Insights (42 vs 15 Hotelbeds XML PROD-BUG-409) and exports full 55000+ CSV', async () => {
    await ui.switchUser('vikram');

    const totalTickets = await ui.getStatTotal();
    assert.equal(totalTickets, SEED_COUNT + createdTicketsCount);

    await ui.selectView('lead');
    await page.waitForFunction(() => {
      const outlet = document.querySelector('#view-outlet');
      return Boolean(outlet && /Hotelbeds XML/i.test(outlet.textContent || ''));
    });
    const insightsText = await page.locator('#view-outlet').textContent();
    assert.match(insightsText, /Hotelbeds XML/i);
    assert.match(insightsText, /PROD-BUG-409/);
    assert.match(insightsText, /\b42\b/);
    assert.match(insightsText, /\b15\b/);

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#export-csv-btn').click(),
    ]);
    await ui.waitForBannerText('#status-banner', /Exported CSV ledger/i);

    const csvText = await readDownloadText(download);
    const lines = csvText.trimEnd().split('\n');
    assert.match(lines[0], /^id,tboh,agency,region,/);
    assert.equal(lines.length, totalTickets + 1, 'CSV must include header + all seeded and created tickets');
    assert.match(csvText, /TBOH-77419/);
    assert.match(csvText, /TBOH-88301/);
    assert.match(csvText, /TBOH-99104/);
  });

  it('Journey 5: finance approves and executes 77419 refund and is blocked from self-approving own refund', async () => {
    await ui.switchUser('finance');
    assert.equal((await page.locator('#current-role').textContent()).trim(), 'finance');

    await ui.selectView('finance');
    await ui.openTicketDrawer(77419);

    await ui.waitForDrawerText(/\$850\.00/);
    await ui.waitForDrawerText(/PENDING/);

    // Approve tariq's refund on 77419
    await page.locator('#detail-drawer [data-approve-refund-id]').first().click();
    await ui.waitForBannerText('#status-banner', /Refund approved/i);
    await ui.waitForDrawerText(/APPROVED/);

    // Execute approved refund on 77419 -> RESOLVED
    await page.locator('#detail-drawer [data-execute-refund-id]').first().click();
    await ui.waitForBannerText('#status-banner', /Refund executed/i);
    await ui.waitForDrawerText(/EXECUTED/);
    await ui.waitForDrawerText(/RESOLVED/);
    await ui.closeDrawer();

    // Independent approver guard: finance cannot self-approve a refund finance initiated
    await ui.selectView('triage');
    await ui.searchQueue('88301');
    await ui.openTicketDrawer(88301);
    await page.locator('#action-refund-cents').fill('10000');
    await page.locator('#action-refund-key').fill('ui-fin-self-88301');
    await page.locator('#action-refund-form button[type="submit"]').click();
    await ui.waitForBannerText('#status-banner', /Refund requested/i);
    await ui.waitForDrawerText(/\$100\.00/);

    await page.locator('#detail-drawer [data-approve-refund-id]').first().click();
    await ui.waitForBannerText('#error-banner', /self-approve|Independent finance approver/i);
    await ui.closeDrawer();
    await ui.resetFilters();
  });
  it('Manager coverage controls affect live intake and survive reload', async () => {
    await ui.switchUser('priya');
    await ui.selectView('em');
    const coverage = page.locator('#shift-tariq');
    await coverage.locator('[name=available]').uncheck();
    await coverage.locator('button').click();
    await ui.waitForBannerText('#status-banner', /coverage saved/i);
    await page.reload();
    await ui.selectView('em');
    assert.equal(await coverage.locator('[name=available]').isChecked(),false);
    await ui.switchUser('dxb');
    await page.click('#open-create-btn');
    await page.fill('#create-tboh','TBOH-DXB-101');
    await page.fill('#create-title-input','Missing voucher at check-in');
    await page.fill('#create-description','Hotel needs a voucher');
    const state = page.waitForResponse(r=>r.url().endsWith('/api/state'));
    await page.click('#create-ticket-form button[type=submit]');
    const data=await (await state).json();
    const ticket=data.tickets.find(t=>t.title==='Missing voucher at check-in');
    assert.equal(ticket.intent,'VOUCHER');
    await ui.waitForBannerText('#status-banner', /Ticket created/i);
    const staff=page.waitForResponse(r=>r.url().endsWith('/api/state'));
    await ui.switchUser('tariq');
    const routed=(await (await staff).json()).tickets.find(t=>t.id===ticket.id);
    assert.equal(routed.owner,null);
    assert.equal(routed.queue,'TRIAGE');
  });
});
