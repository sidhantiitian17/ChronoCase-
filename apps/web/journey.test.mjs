import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
test('A + D in browser: create, isolate, escalate, claim, reload', async () => {
  const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(process.env.DEMO_URL ?? 'http://127.0.0.1:3101');
    const role = page.getByLabel('Demo role');
    const detail = page.getByRole('complementary', { name: 'Ticket detail' });
    const ticket = () => page.getByRole('button', { name: /Third contact/ });
    await role.selectOption('dxb');
    await page.getByRole('button', { name: 'Create refund ticket' }).click();
    assert.match(await detail.innerText(), /#77417/);
    assert.match(await detail.innerText(), /#77418/);
    assert.doesNotMatch(await detail.innerText(), /88110|Finance review pending/);
    await role.selectOption('lon');
    assert.equal(await ticket().count(), 0);
    await role.selectOption('elena');
    await ticket().click();
    assert.match(await detail.innerText(), /180 min/);
    await page.getByRole('button', { name: 'Escalate', exact: true }).click();
    await role.selectOption('priya');
    await ticket().click();
    await page.getByRole('button', { name: 'Claim ticket' }).click();
    assert.match(await detail.innerText(), /Claimed by Priya/);
    await page.reload();
    await role.selectOption('priya');
    await ticket().click();
    assert.match(await detail.innerText(), /Claimed by Priya/);
  } finally { await browser.close(); }
});
test('C in browser: supplier TO/CC survive transfer; agency thread stays separate', async () => {
  const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(process.env.DEMO_URL ?? 'http://127.0.0.1:3101');
    const ticket = page.getByRole('button', { name: /Supplier refund correspondence/ });
    await ticket.click();
    const supplier = page.getByRole('region', { name: 'Supplier conversation' });
    const agency = page.getByRole('region', { name: 'Agency conversation' });
    await supplier.getByRole('textbox').fill('Please confirm the supplier refund.');
    await supplier.getByRole('button', { name: 'Record preview' }).click();
    const before = await supplier.locator('dl').innerText();
    await page.getByRole('button', { name: 'Transfer to Supplier disputes' }).click();
    assert.equal(await supplier.locator('dl').innerText(), before);
    assert.match(await supplier.innerText(), /Preview recipients: reservations@hotel.example, ops@partner.example/);
    assert.match(await agency.innerText(), /refunds@agency.example/);
    assert.doesNotMatch(await agency.innerText(), /supplier refund/);
    await page.reload();
    await ticket.click();
    assert.equal(await supplier.locator('dl').innerText(), before);
    await page.getByLabel('Demo role').selectOption('dxb');
    await ticket.click();
    assert.equal(await supplier.count(), 0);
  } finally { await browser.close(); }
});
