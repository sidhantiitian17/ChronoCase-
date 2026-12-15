import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { FIXTURE } from '@chronocase/shared';

const enabled = process.env.CHRONOCASE_DISPOSABLE_DB === '1';
function start() {
  const url = new URL(process.env.DEMO_URL ?? 'http://127.0.0.1:3101');
  if (url.protocol !== 'http:' || !['127.0.0.1','localhost','[::1]'].includes(url.hostname)) {
    throw new Error('Live tests require a disposable loopback instance.');
  }
  return chromium.launch({ headless: true }).then(async browser => {
    const page = await browser.newPage({ timezoneId: 'UTC' });
    await page.goto(url.href);
    await page.getByRole('button', { name: 'Live API' }).click();
    return { page, browser, detail: page.getByRole('complementary', { name: 'Live ticket detail' }) };
  });
}

async function login(page, role) {
  const logout = page.getByRole('button', { name: 'Sign out of demo' });
  if (await logout.count()) await logout.click();
  await page.getByLabel('Demo account').selectOption(role);
  await page.getByRole('button', { name: 'Connect to API' }).click();
  await page.getByRole('region', { name: 'Live queue' }).waitFor();
}

test('live A+D: create, isolate, escalate, claim and persistence across reload', { skip: !enabled }, async () => {
  const { page, browser, detail } = await start();
  try {
    await login(page, 'dxb');
    await page.getByLabel('Booking reference').fill('TBOH-774I9');
    await page.getByLabel('Title', { exact: true }).fill('Third contact · live refund test');
    await page.getByLabel('Intent', { exact: true }).selectOption('REFUND::STATUS');
    await page.getByLabel('Check-in (local time)').fill(FIXTURE.checkIn.slice(0,16));
    await page.getByLabel('Cancellation deadline (local time)').fill(FIXTURE.lcd.slice(0,16));
    await page.getByRole('button', { name: 'Create ticket' }).click();
    await detail.getByText(/180 min slack/).waitFor();
    assert.match(await detail.innerText(), /77417/);
    assert.match(await detail.innerText(), /77418/);
    assert.doesNotMatch(await detail.innerText(), /88110/);
    await login(page, 'lon');
    assert.equal(await page.getByRole('button', { name: /Third contact · live refund test/ }).count(), 0);
    await login(page, 'elena');
    await page.getByRole('button', { name: /Third contact · live refund test/ }).click();
    await detail.getByText(/Routing:/).waitFor();
    await detail.getByRole('button', { name: 'Escalate', exact: true }).click();
    await login(page, 'priya');
    await page.getByRole('button', { name: /Third contact · live refund test/ }).click();
    await detail.getByRole('button', { name: 'Claim ticket' }).click();
    await detail.getByText(/Priya Nair/).first().waitFor();
    await page.reload();
    await page.getByRole('button', { name: 'Live API' }).click();
    await login(page, 'priya');
    await page.getByRole('button', { name: /Third contact · live refund test/ }).click();
    await detail.getByText(/Priya Nair/).first().waitFor();
  } finally { await browser.close(); }
});

test('live C: transfer persists envelope TO/CC and existing message recipient snapshots', { skip: !enabled }, async () => {
  const { page, browser, detail } = await start();
  try {
    await login(page, 'elena');
    await page.getByRole('button', { name: /#90213/ }).click();
    const envelopes = detail.locator('.envelopes');
    await envelopes.waitFor();
    const before = await envelopes.innerText();
    assert.match(before, /SUPPLIER/);
    assert.match(before, /AGENCY/);
    await detail.getByLabel('Transfer queue').selectOption('MEA_OPS');
    await detail.getByRole('button', { name: 'Transfer ticket', exact: true }).click();
    await detail.getByText(/Unassigned.*MEA OPS|Elena.*MEA OPS|Omar.*MEA OPS/).first().waitFor();
    assert.equal(await envelopes.innerText(), before);
    await login(page, 'lon');
    await page.getByRole('button', { name: /#90213/ }).click();
    await detail.getByText(/#90213/).waitFor();
    assert.equal(await detail.locator('.envelopes').count(), 0);
  } finally { await browser.close(); }
});
