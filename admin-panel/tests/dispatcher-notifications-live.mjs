import assert from 'node:assert/strict';
import { chromium } from 'playwright';

// Intercepted responses keep the test independent of shared server data.
const origin = process.env.QA_DASHBOARD_ORIGIN || 'http://127.0.0.1:4173';
const browser = await chromium.launch({ headless: true, executablePath: process.env.QA_BROWSER_PATH || undefined });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  let mode = 'first';
  const incident = title => ({ id: title === 'Old incident' ? 1 : 2, title, description: 'Test', latitude: 32, longitude: 34, status: 'OPEN', priority: 'HIGH', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', assignments: [] });
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' };
    if (path.endsWith('/auth/session/')) return route.fulfill({ headers, json: { authenticated: true, user: { id: 1, username: 'qa', email: 'qa@example.test', name: 'QA', role: 'manager', is_staff: true } } });
    if (path.endsWith('/alerts/')) {
      if (mode === 'error') return route.fulfill({ status: 503, headers, json: { detail: 'temporary failure' } });
      return route.fulfill({ headers, json: [incident(mode === 'first' ? 'Old incident' : 'New incident')] });
    }
    if (path.endsWith('/user/')) return route.fulfill({ headers, json: [] });
    return route.fulfill({ status: 404, headers, json: {} });
  });
  await page.goto(`${origin}/geography`);
  await page.getByRole('button', { name: 'התראות', exact: true }).first().click();
  const modal = page.locator('.alert-modal');
  const old = modal.getByRole('button', { name: /Old incident/ });
  await old.focus();
  await page.keyboard.press('Enter');
  await modal.getByText('סטטוס:').waitFor();
  await modal.getByRole('button', { name: 'סגור', exact: true }).first().click();
  mode = 'error';
  await page.getByRole('button', { name: 'התראות', exact: true }).first().click();
  await modal.getByRole('alert').waitFor();
  assert.equal(await modal.getByText('Old incident').count(), 0, 'old detail must not remain visible after reopen failure');
  mode = 'second';
  await modal.getByRole('button', { name: 'נסה שוב' }).click();
  await modal.getByRole('button', { name: /New incident/ }).waitFor();
  console.log('Notifications reopen, keyboard selection, failure and retry passed.');
} finally {
  await browser.close();
}
