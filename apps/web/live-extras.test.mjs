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
