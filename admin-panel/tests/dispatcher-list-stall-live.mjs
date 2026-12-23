import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = process.env.QA_DASHBOARD_ORIGIN || 'http://localhost:5173';
const browser = await chromium.launch({ headless: true, executablePath: process.env.QA_BROWSER_PATH || undefined });
try {
  const page = await browser.newPage();
  let requests = 0;
  let stall = false;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' };
    if (path.endsWith('/auth/session/')) return route.fulfill({ headers, json: { authenticated: true, user: { id: 1, username: 'qa', email: 'qa@example.test', name: 'QA', role: 'manager', is_staff: true } } });
    if (path.endsWith('/alerts/')) {
      requests++;
      if (stall) { stall = false; return; } // Accept the request without responding.
      return route.fulfill({ headers, json: [{ id: 1, title: 'QA stalled refresh', description: '', latitude: 32.08, longitude: 34.78, status: 'OPEN', priority: 'HIGH', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', assignments: [] }] });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto(`${origin}/events-table`);
  await page.getByText('QA stalled refresh').waitFor();
  await page.getByLabel('חיפוש אירוע').fill('does-not-match');
  await page.getByText('לא נמצאו אירועים התואמים לסינון.').waitFor();
  await page.getByLabel('חיפוש אירוע').fill('STALLED');
  await page.getByText('QA stalled refresh').waitFor();
  const filters = page.locator('.event-table thead select');
  await filters.nth(0).selectOption('OPEN');
  await filters.nth(1).selectOption('LOW');
  await page.getByText('לא נמצאו אירועים התואמים לסינון.').waitFor();
  await filters.nth(1).selectOption('HIGH');
  await page.getByText('QA stalled refresh').waitFor();
  stall = true;
  await page.getByRole('button', { name: 'רענן', exact: true }).click();
  await page.waitForTimeout(23000);
  console.log(JSON.stringify({ requests, refreshDisabled: await page.getByRole('button', { name: 'רענן', exact: true }).isDisabled(), warnings: await page.getByRole('alert').count(), dispatchDisabled: await page.getByRole('button', { name: 'שבץ', exact: true }).isDisabled() }));
  assert.equal(await page.getByRole('alert').count(), 1, 'stalled refresh should show error');
  assert.equal(await page.getByRole('button', { name: 'שבץ', exact: true }).isDisabled(), true, 'stale incident actions should be disabled');
  await page.getByRole('button', { name: 'נסה שוב' }).click();
  await page.getByRole('alert').waitFor({ state: 'hidden' });
  assert.equal(await page.getByRole('button', { name: 'שבץ', exact: true }).isEnabled(), true);
  console.log('A stalled refresh shows a warning, blocks stale actions and recovers on retry.');
} finally {
  await browser.close();
}
