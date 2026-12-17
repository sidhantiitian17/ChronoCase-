import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { FIXTURE } from '@chronocase/shared';

const enabled = process.env.CHRONOCASE_DISPOSABLE_DB === '1';
const suite = { skip: !enabled, timeout: 90_000 };

async function run(work) {
  const url = new URL(process.env.DEMO_URL ?? 'http://127.0.0.1:3101');
  assert.equal(url.protocol, 'http:');
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'Use a disposable loopback API.');
  const browser = await chromium.launch({ headless: true,
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' });
    page.setDefaultTimeout(12_000);
    await page.goto(url.href);
    await page.getByRole('button', { name: 'Live API', exact: true }).click();
    await work(page);
  } finally { await browser.close(); }
}

async function login(page, actor) {
  const logout = page.getByRole('button', { name: 'Sign out of demo' });
  if (await logout.count()) await logout.click();
  await page.getByLabel('Demo account').selectOption(actor);
  await page.getByRole('button', { name: 'Connect to API' }).click();
  await page.getByRole('region', { name: 'Live queue' }).waitFor();
}

async function openTicket(page, ref, title) {
  await page.getByLabel('Filter by booking reference').fill(ref);
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await page.getByRole('button', { name: new RegExp(title) }).click();
  const detail = page.getByRole('complementary', { name: 'Live ticket detail' });
  await detail.getByRole('heading', { name: title, exact: true }).waitFor();
  return detail;
}

async function mutate(page, method, byPath, action, status) {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === method && byPath.test(new URL(r.url()).pathname)),
    action(),
  ]);
  if (status) assert.equal(response.status(), status, `Unexpected ${method} ${new URL(response.url()).pathname}`);
  else assert.ok(response.ok(), `${method} ${new URL(response.url()).pathname} returned ${response.status()}`);
  return response;
}

test('extras: Lead creates and edits a macro, Agent applies it, Lead deletes it', suite, () => run(async page => {
  const suffix = String(Date.now()).slice(-8);
  const macro = 'Browser macro ' + suffix, changed = macro + ' updated';
  const template = 'Synthetic template for browser verification.';
  const edited = 'Edited macro text ' + suffix;
  await login(page, 'vikram');
  await page.getByRole('button', { name: 'Macro library', exact: true }).click();
  const library = page.getByRole('region', { name: 'Manage macros' });
  await library.getByLabel('Title', { exact: true }).fill(macro);
  await library.getByLabel('Template', { exact: true }).fill(template);
  await mutate(page, 'POST', /^\/api\/macros$/, () => library.getByRole('button', { name: 'Save macro' }).click());
  await library.getByRole('button', { name: 'Edit ' + macro, exact: true }).click();
  await library.getByLabel('Title', { exact: true }).fill(changed);
  await mutate(page, 'POST', /^\/api\/macros\/[^/]+$/, () => library.getByRole('button', { name: 'Save macro' }).click());
  await library.getByRole('button', { name: 'Edit ' + changed, exact: true }).waitFor();

  await login(page, 'elena');
  assert.equal(await page.getByRole('button', { name: 'Macro library', exact: true }).count(), 0);
  const detail = await openTicket(page, 'TBOH-90213', 'Room type mismatch, supplier contacted');
  const panel = detail.getByRole('region', { name: 'Ticket macros' });
  await panel.getByLabel('Choose a macro').selectOption({ label: changed + ' (general)' });
  assert.equal(await panel.getByLabel('Macro text').inputValue(), template);
  await panel.getByLabel('Macro text').fill(edited);
  await mutate(page, 'POST', /^\/api\/tickets\/90213\/macros\/[^/]+\/apply$/, () => panel.getByRole('button', { name: 'Apply macro' }).click());
  await detail.getByText(edited, { exact: true }).first().waitFor();

  await login(page, 'vikram');
  await page.getByRole('button', { name: 'Macro library', exact: true }).click();
  await library.getByRole('button', { name: 'Delete ' + changed, exact: true }).click();
  await mutate(page, 'DELETE', /^\/api\/macros\/[^/]+$/, () => library.getByRole('button', { name: 'Confirm deletion' }).click());
  await library.getByText(changed, { exact: true }).waitFor({ state: 'hidden' });
}));

test('extras: resolved DXB ticket is rated once, with analytics visible to Lead', suite, () => run(async page => {
  const title = 'Browser satisfaction case ' + String(Date.now()).slice(-8);
  const ref = 'TBOH-774I9';
  await login(page, 'dxb');
  assert.equal(await page.getByRole('button', { name: 'Satisfaction', exact: true }).count(), 0);
  await page.getByLabel('Booking reference', { exact: true }).fill(ref);
  await page.getByLabel('Title', { exact: true }).fill(title);
  await page.getByLabel('Intent', { exact: true }).selectOption('REFUND::STATUS');
  await page.getByLabel('Check-in (local time)').fill(FIXTURE.checkIn.slice(0, 16));
  await page.getByLabel('Cancellation deadline (local time)').fill(FIXTURE.lcd.slice(0, 16));
  await mutate(page, 'POST', /^\/api\/tickets$/, () => page.getByRole('button', { name: 'Create ticket' }).click());

  await login(page, 'elena');
  const staff = await openTicket(page, 'TBOH-77419', title);
  const status = staff.getByLabel('Change status');
  if (!await status.locator('option[value=RESOLVED]').count()) {
    await status.selectOption('OPEN');
    await mutate(page, 'POST', /^\/api\/tickets\/\d+\/status$/, () => staff.getByRole('button', { name: 'Save status' }).click());
  }
  await status.selectOption('RESOLVED');
  await mutate(page, 'POST', /^\/api\/tickets\/\d+\/status$/, () => staff.getByRole('button', { name: 'Save status' }).click());

  await login(page, 'dxb');
  const requester = await openTicket(page, 'TBOH-77419', title);
  assert.equal(await requester.getByRole('region', { name: 'Ticket macros' }).count(), 0);
  const csat = requester.getByRole('region', { name: 'Customer satisfaction', exact: true });
  await csat.getByLabel('Overall rating').selectOption('2');
  await csat.getByLabel('Feedback (optional)', { exact: true }).fill('Synthetic browser feedback.');
  await mutate(page, 'POST', /^\/api\/tickets\/\d+\/csat$/, () => csat.getByRole('button', { name: 'Submit rating' }).click());
  await csat.getByText('Rating submitted: 2 of 5.').waitFor();
  assert.equal(await csat.getByRole('button', { name: 'Submit rating' }).count(), 0);

  await login(page, 'vikram');
  await page.getByRole('button', { name: 'Satisfaction', exact: true }).click();
  const analytics = page.getByRole('region', { name: 'Customer satisfaction analytics' });
  await analytics.getByRole('table', { name: 'Rating distribution' }).waitFor();
  await analytics.getByText(/Synthetic browser feedback\./).waitFor();
}));

test('extras: only Lead can list webhooks; no outbound test delivery', suite, () => run(async page => {
  await login(page, 'elena');
  assert.equal(await page.getByRole('button', { name: 'Webhooks', exact: true }).count(), 0);
  await login(page, 'vikram');
  await mutate(page, 'GET', /^\/api\/webhooks$/, () => page.getByRole('button', { name: 'Webhooks', exact: true }).click());
  await page.getByRole('region', { name: 'Webhooks', exact: true }).getByText('No webhooks configured.').waitFor();
}));

test('conversation intent: requester cannot suggest, staff apply a rule-backed change and see its timeline', suite, () => run(async page => {
  const ref = 'TBOH-68291';
  const title = 'Browser conversation follow-up';
  const button = 'Suggest intent from conversation';
  await login(page, 'dxb');
  await page.getByLabel('Booking reference', { exact: true }).fill(ref);
  await page.getByLabel('Title', { exact: true }).fill(title);
  await page.getByLabel('Intent', { exact: true }).selectOption('REFUND::STATUS');
  await mutate(page, 'POST', /^\/api\/tickets$/, () => page.getByRole('button', { name: 'Create ticket' }).click());
  const requester = await openTicket(page, ref, title);
  assert.equal(await requester.getByRole('button', { name: button }).count(), 0);
  await requester.getByLabel('Comment', { exact: true }).fill('The guest name is misspelled on the voucher. Please amend the guest name and correct the spelling.');
  await mutate(page, 'POST', /^\/api\/tickets\/\d+\/comments$/, () => requester.getByRole('button', { name: 'Save comment' }).click());
  await login(page, 'elena');
  const staff = await openTicket(page, ref, title);
  const suggestion = '**/api/tickets/*/intent-suggestion';
  await page.route(suggestion, async route => {
    await staff.getByText('Checking the conversation…', { exact: true }).waitFor();
    await route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Test service unavailable' } } });
  });
  await staff.getByRole('button', { name: button }).click();
  await staff.getByText('Test service unavailable', { exact: true }).waitFor();
  await page.unroute(suggestion);
  const res = await mutate(page, 'GET', /\/intent-suggestion$/, () => staff.getByRole('button', { name: button }).click());
  const result = await res.json();
  assert.equal(result.changed, true);
  assert.equal(result.code, 'AMENDMENT::NAME_CHANGE');
  await mutate(page, 'POST', /\/intent$/, () => staff.getByRole('button', { name: 'Use this intent' }).click());
  await staff.getByText(/Intent changed from REFUND::STATUS to AMENDMENT::NAME_CHANGE/).waitFor();
  const stable = await openTicket(page, 'TBOH-90213', 'Room type mismatch, supplier contacted');
  await mutate(page, 'GET', /\/intent-suggestion$/, () => stable.getByRole('button', { name: button }).click());
  await stable.getByText('The current intent still fits', { exact: true }).waitFor();
  assert.equal(await stable.getByRole('button', { name: 'Use this intent' }).count(), 0);
}));

test('supplier portal: opens one thread, preserves recipients, replies when enabled and rejects bad links', suite, () => run(async page => {
  await login(page, 'elena');
  const staff = await openTicket(page, 'TBOH-90213', 'Room type mismatch, supplier contacted');
  const envelope = staff.locator('.envelope').filter({ hasText: 'SUPPLIER' });
  const links = await mutate(page, 'POST', /\/supplier-links$/, () => envelope.getByRole('button', { name: 'Get supplier reply links' }).click());
  const created = (await links.json()).links;
  assert.ok(created.length >= 2);
  const launch = envelope.getByRole('link', { name: created[0].role + ': ' + created[0].email, exact: true });
  const href = await launch.getAttribute('href');
  assert.equal(href, created[0].path);
  const guest = await page.context().browser().newPage({ timezoneId: 'UTC' });
  const origin = new URL(page.url()).origin;
  // The API decides whether replies are on (SUPPLIER_PORTAL_REPLIES in its own env file); read it from the thread.
  const [opened] = await Promise.all([
    guest.waitForResponse(r => r.request().method() === 'GET' && /\/api\/supplier\/threads\/[^/]+$/.test(new URL(r.url()).pathname)),
    guest.goto(origin + href),
  ]);
  assert.equal(opened.status(), 200);
  const repliesOn = (await opened.json()).canReply === true;
  if (process.env.SUPPLIER_PORTAL_REPLIES) assert.equal(repliesOn, process.env.SUPPLIER_PORTAL_REPLIES === '1');
  const recipients = guest.getByRole('region', { name: 'Recipients', exact: true });
  for (const recipient of created) await recipients.getByText(recipient.role + ': ' + recipient.email, { exact: true }).waitFor();
  const send = guest.getByRole('button', { name: 'Send reply', exact: true });
  if (repliesOn) {
    const body = 'Synthetic supplier portal reply';
    await guest.getByLabel('Your reply', { exact: true }).fill(body);
    const [reply] = await Promise.all([
      guest.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/messages')),
      send.click(),
    ]);
    assert.equal(reply.status(), 201);
    await guest.getByText('Reply sent.', { exact: true }).waitFor();
    await staff.getByRole('button', { name: 'Reload details', exact: true }).click();
    await envelope.getByRole('listitem').filter({ hasText: body }).waitFor();
  } else {
    await guest.getByText('This conversation is read-only.', { exact: true }).waitFor();
    assert.equal(await send.count(), 0);
  }
  await guest.route('**/api/supplier/threads/*', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), canReply: false } });
  });
  await guest.reload();
  await guest.getByText('This conversation is read-only.', { exact: true }).waitFor();
  assert.equal(await send.count(), 0);
  await guest.unroute('**/api/supplier/threads/*');
  await guest.goto(origin + '/supplier/invalid');
  await guest.getByRole('heading', { name: 'This link is not valid or has expired' }).waitFor();
  assert.equal(await guest.getByRole('region', { name: 'Recipients', exact: true }).count(), 0);
}));
