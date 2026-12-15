import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright';
import { API, FIXTURE } from '@chronocase/shared';

const enabled = process.env.CHRONOCASE_DISPOSABLE_DB === '1';
function start() {
  const url = new URL(process.env.DEMO_URL ?? 'http://127.0.0.1:3101');
  if (url.protocol !== 'http:' || !['127.0.0.1','localhost','[::1]'].includes(url.hostname)) {
    throw new Error('Live tests require a disposable loopback instance.');
  }
  return chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) }).then(async browser => {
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

async function filterBooking(page, ref) {
  await page.getByLabel('Filter by booking reference').fill(ref);
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await page.getByText('Loading live data…').waitFor({ state: 'hidden' });
}

test('live A+D: create, isolate, escalate, claim and persistence across reload', { skip: !enabled }, async () => {
  const { page, browser, detail } = await start();
  try {
    await login(page, 'dxb');
    await page.getByLabel('Booking reference', { exact: true }).fill('TBOH-774I9');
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
    await filterBooking(page, 'TBOH-77419');
    assert.equal(await page.getByRole('button', { name: /Third contact · live refund test/ }).count(), 0);
    await login(page, 'elena');
    await filterBooking(page, 'TBOH-77419');
    await page.getByRole('button', { name: /Third contact · live refund test/ }).click();
    await detail.getByText(/Routing:/).waitFor();
    await detail.getByRole('button', { name: 'Escalate', exact: true }).click();
    await login(page, 'priya');
    await filterBooking(page, 'TBOH-77419');
    await page.getByRole('button', { name: /Third contact · live refund test/ }).click();
    await detail.getByRole('button', { name: 'Claim ticket' }).click();
    await detail.getByText(/Priya Nair/).first().waitFor();
    await page.reload();
    await page.getByRole('button', { name: 'Live API' }).click();
    await login(page, 'priya');
    await filterBooking(page, 'TBOH-77419');
    await page.getByRole('button', { name: /Third contact · live refund test/ }).click();
    await detail.getByText(/Priya Nair/).first().waitFor();
  } finally { await browser.close(); }
});

test('live C: transfer persists envelope TO/CC and existing message recipient snapshots', { skip: !enabled }, async () => {
  const { page, browser, detail } = await start();
  try {
    await login(page, 'elena');
    await filterBooking(page, 'TBOH-90213');
    await page.getByRole('button', { name: /#90213/ }).click();
    const envelopes = detail.locator('.envelopes');
    await envelopes.waitFor();
    const before = await envelopes.innerText();
    assert.match(before, /SUPPLIER/);
    assert.match(before, /AGENCY/);
    await detail.getByLabel('Transfer queue').selectOption('MEA_OPS');
    await detail.getByRole('button', { name: 'Transfer ticket', exact: true }).click();
    await detail.getByText(/Unassigned.*MEA OPS|Elena.*MEA OPS|Omar.*MEA OPS/i).first().waitFor();
    assert.equal(await envelopes.innerText(), before);
    const supplier = envelopes.locator('.envelope').filter({ hasText: 'SUPPLIER' });
    await supplier.getByLabel('Reply in supplier thread').fill('Synthetic post-transfer reply');
    await supplier.getByRole('button', { name: 'Log reply' }).click();
    await supplier.getByText('Synthetic post-transfer reply').waitFor();
    const reply = supplier.getByRole('listitem').filter({ hasText: 'Synthetic post-transfer reply' });
    assert.match(await reply.innerText(), /Recipients: .*hotelbeds\.com.*jumeirah-dubai\.ae/);
    await login(page, 'lon');
    await filterBooking(page, 'TBOH-90213');
    await page.getByRole('button', { name: /#90213/ }).click();
    await detail.getByText(/#90213/).waitFor();
    assert.equal(await detail.locator('.envelopes').count(), 0);
  } finally { await browser.close(); }
});

test('live B: urgent ticket routes to a regional owner, then can be unassigned', { skip: !enabled }, async () => {
  const { page, browser, detail } = await start();
  try {
    await login(page, 'dxb');
    const title = 'Urgent · live routing test';
    await page.getByLabel('Booking reference', { exact: true }).fill('TBOH-66002');
    await page.getByLabel('Title', { exact: true }).fill(title);
    await page.getByLabel('Priority', { exact: true }).selectOption('URGENT');
    await page.getByLabel('Intent', { exact: true }).selectOption('AMENDMENT::DATE_CHANGE');
    await page.getByRole('button', { name: 'Create ticket' }).click();
    await detail.getByText(title, { exact: true }).waitFor();
    await login(page, 'elena');
    await filterBooking(page, 'TBOH-66002');
    await page.getByRole('button', { name: new RegExp(title) }).click();
    await detail.getByText(/Tariq.*MEA OPS/i).first().waitFor();
    assert.match(await detail.getByText(/Routing:/).innerText(), /URGENT/i);
    await detail.getByLabel('Assignee', { exact: true }).selectOption('');
    await detail.getByRole('button', { name: 'Save assignment' }).click();
    await detail.getByText(/Unassigned.*MEA OPS/i).first().waitFor();
  } finally { await browser.close(); }
});

test('live E: lead opens an exact theme example and downloads the full CSV', {
  skip: !enabled || process.env.CHRONOCASE_TEST_ENGINES !== '1',
}, async () => {
  const { page, browser, detail } = await start();
  try {
    await login(page, 'vikram');
    const loadMore = page.getByRole('button', { name: 'Load more tickets', exact: true });
    if (await loadMore.count()) {
      await loadMore.click();
      await page.getByText(/^400 of .* tickets loaded$/).waitFor();
    }
    await page.getByRole('button', { name: 'Insights', exact: true }).click();
    const themes = page.getByRole('region', { name: 'Weekly themes' });
    const example = themes.getByRole('button', { name: /^#\d+/ }).first();
    await example.waitFor();
    const id = (await example.innerText()).match(/^#(\d+)/)[1];
    await example.click();
    await detail.getByText(new RegExp('#' + id + '(?!\\d)')).first().waitFor();
    await page.getByRole('button', { name: 'Insights', exact: true }).click();
    const downloaded = page.waitForEvent('download');
    await themes.getByRole('button', { name: 'Export CSV', exact: true }).click();
    const csv = await readFile(await (await downloaded).path(), 'utf8');
    assert.match(csv, /^id,booking_ref,agency_code,/);
    assert.ok(csv.split(/\r?\n/).filter(line => /^\d+,/.test(line)).length >= 55_000);
  } finally { await browser.close(); }
});

test('live calendar: staff can inspect regional closures and advance the frozen clock', {
  skip: !enabled,
  timeout: 90_000,
}, async () => {
  const { page, browser } = await start();
  try {
    await login(page, 'elena');
    await page.getByRole('button', { name: 'Calendar', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Regional calendar' });
    await dialog.getByText('Frozen demo clock', { exact: true }).waitFor();
    await dialog.getByRole('region', { name: 'Regional closures' }).waitFor();
    const before = await dialog.getByRole('region', { name: 'Simulation clock' }).innerText();
    const advance = dialog.getByRole('button', { name: '+30 min', exact: true });
    assert.equal(await advance.count(), 1, 'Set CHRONOCASE_SIM=1 on the disposable demo API for the clock test');
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/sim/clock', { timeout: 60_000 }),
      advance.click(),
    ]);
    assert.equal(response.status(), 200, 'The disposable demo API must accept the clock change');
    await dialog.getByText(/SLA changes, .* escalations/).waitFor();
    assert.notEqual(await dialog.getByRole('region', { name: 'Simulation clock' }).innerText(), before);
    await dialog.getByRole('button', { name: 'Close calendar' }).click();
    await dialog.waitFor({ state: 'hidden' });
  } finally { await browser.close(); }
});

test('live branding uses the signed-in organization and restores the sign-in identity', { skip: !enabled }, async t => {
  const { page, browser } = await start();
  try {
    const loginResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/login');
    await login(page, 'elena');
    const signedIn = (await (await loginResponse).json()).user;
    if (!signedIn.organization) { t.skip('This older API does not return organization branding'); return; }
    const appearance = signedIn.organization.branding;
    await page.waitForFunction(name=>document.title.startsWith(name), appearance.productName);
    assert.ok((await page.locator('.workspace-masthead .brand').innerText()).includes(appearance.productName));
    const css = await page.locator('main.workspace-main').evaluate(node => ({
      nav: getComputedStyle(node).getPropertyValue('--brand-nav').trim(),
      accent: getComputedStyle(node).getPropertyValue('--brand-accent').trim(),
    }));
    assert.deepEqual(css, { nav: appearance.primaryColor, accent: appearance.accentColor });
    await page.getByRole('button', { name: 'Sign out of demo' }).click();
    await page.getByRole('button', { name: 'Connect to API' }).waitFor();
    const { branding } = await import('./app/branding.mjs');
    await page.waitForFunction(name=>document.title.startsWith(name), branding.name);
    assert.equal(await page.locator('main.workspace-main').evaluate(node=>
      getComputedStyle(node).getPropertyValue('--brand-accent').trim()), branding.accent);
  } finally { await browser.close(); }
});

test('live stream updates a second signed-in queue without waiting for polling', {
  skip: !enabled || !API.events,
  timeout: 50_000,
}, async () => {
  const { page: viewer, browser } = await start();
  try {
    const streamResponse = viewer.waitForResponse(response => new URL(response.url()).pathname === '/api/events');
    await login(viewer, 'elena');
    const stream = await streamResponse;
    await viewer.getByText('Live updates connected', { exact: true }).waitFor();
    const bookingRef = 'TBOH-90213';
    await filterBooking(viewer, bookingRef);
    const row = viewer.getByRole('row').filter({ hasText: '#90213' });
    await row.getByText('PENDING', { exact: true }).waitFor();

    const actor = await browser.newPage({ timezoneId:'UTC' });
    await actor.goto(viewer.url());
    await actor.getByRole('button', { name: 'Live API' }).click();
    await login(actor, 'tariq');
    await filterBooking(actor, bookingRef);
    await actor.getByRole('button', { name: /#90213/ }).click();
    const detail = actor.getByRole('complementary', { name: 'Live ticket detail' });
    await detail.getByLabel('Change status').selectOption('OPEN');
    await detail.getByRole('button', { name: 'Save status' }).click();
    await detail.getByText('OPEN', { exact: true }).waitFor();

    await viewer.bringToFront();
    try { await row.getByText('OPEN', { exact: true }).waitFor({ timeout: 8_000 }); }
    catch (failure) {
      const enc = (await stream.allHeaders())['content-encoding'] ?? 'identity';
      console.log('Stream response encoding:', enc, '; viewer visibility:', await viewer.evaluate(()=>document.visibilityState));
      throw failure;
    }
  } finally { await browser.close(); }
});

test('live tenant configuration names drive filter and transfer choices', { skip: !enabled || !API.orgConfig }, async () => {
  const { page, browser, detail } = await start();
  try {
    const response = page.waitForResponse(result => new URL(result.url()).pathname === '/api/org/config');
    await login(page, 'elena');
    const r = await response;
    assert.ok(r.ok());
    const config = await r.json();
    assert.ok(config.queues.some(queue => queue.kind === 'TEAM') && config.regions.length);
    const names = locator => locator.locator('option').evaluateAll(options => options
      .filter(option=>option.value).map(option=>[option.value, option.label]));
    const teamFilter = page.getByLabel('Team queue', { exact:true });
    await teamFilter.locator('option').filter({hasText:config.queues.find(queue=>queue.kind==='TEAM').name}).first().waitFor({state:'attached'});
    assert.deepEqual(await names(teamFilter), config.queues.filter(queue=>queue.kind==='TEAM').map(queue=>[queue.code,queue.name]));
    assert.deepEqual(await names(page.getByLabel('Region', { exact:true })), config.regions.map(region=>[region.code,region.name]));
    await filterBooking(page, 'TBOH-90213');
    await page.getByRole('button',{name:/#90213/}).click();
    const transfer = detail.getByLabel('Transfer queue', {exact:true});
    await transfer.waitFor();
    assert.deepEqual(await names(transfer), config.queues.filter(queue=>queue.code!=='ESCALATIONS').map(queue=>[queue.code,queue.name]));
    await login(page,'dxb');
    await page.getByLabel('Title', {exact:true}).fill('Draft from the previous demo account');
    await login(page,'lon');
    assert.equal(await page.getByLabel('Title', {exact:true}).inputValue(), '');
  } finally { await browser.close(); }
});
