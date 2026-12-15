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
