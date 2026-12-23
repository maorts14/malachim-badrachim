// Read-only local browser test. Requires QA_BROWSER_USER and QA_BROWSER_PASSWORD;
// QA_BROWSER_PATH optionally selects an installed Chrome executable.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const { QA_BROWSER_USER, QA_BROWSER_PASSWORD, QA_BROWSER_PATH } = process.env;
if (!QA_BROWSER_USER || !QA_BROWSER_PASSWORD) throw new Error('QA browser credentials are required.');
const browser = await chromium.launch({ headless: true, executablePath: QA_BROWSER_PATH || undefined });
try {
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    const page = await browser.newPage({ viewport });
    await page.goto('http://localhost:5173/');
    await page.getByPlaceholder('you@example.com').fill(QA_BROWSER_USER);
    await page.locator('input[type=password]').fill(QA_BROWSER_PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.waitForURL('**/events-table');
    if (viewport.width < 700) await page.getByRole('button', { name: 'פתח תפריט' }).click();
    await page.getByRole('button', { name: /אירוע חדש/ }).click();
    const latitude = page.getByLabel('קו רוחב');
    const longitude = page.getByLabel('קו אורך');
    assert.equal(await latitude.inputValue(), '');
    assert.equal(await longitude.inputValue(), '');
    assert.equal(await page.locator('.leaflet-marker-icon').count(), 0);
    await page.locator('.leaflet-container').click({ position: { x: 120, y: 120 } });
    assert.notEqual(await latitude.inputValue(), '');
    assert.notEqual(await longitude.inputValue(), '');
    await page.locator('.leaflet-marker-icon').waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'צור אירוע' }).click({ trial: true });
    await latitude.fill('91');
    assert.equal(await page.locator('.leaflet-marker-icon').count(), 0);
    await page.getByRole('button', { name: 'בטל', exact: true }).click();
    if (viewport.width < 700) await page.getByRole('button', { name: 'פתח תפריט' }).click();
    await page.getByRole('button', { name: /אירוע חדש/ }).click();
    assert.equal(await page.getByLabel('קו רוחב').inputValue(), '');
    assert.equal(await page.getByLabel('קו אורך').inputValue(), '');
    await page.getByRole('button', { name: 'בטל', exact: true }).click();
    console.log(`Map selection and reset passed at ${viewport.width}x${viewport.height}.`);
    await page.close();
  }
} finally {
  await browser.close();
}
