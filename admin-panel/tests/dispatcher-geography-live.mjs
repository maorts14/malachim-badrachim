import assert from 'node:assert/strict';
import { chromium } from 'playwright';

// Browser test with intercepted local API responses; no server data is modified.
const browser = await chromium.launch({ headless: true, executablePath: process.env.QA_BROWSER_PATH || undefined });
try {
  const origin = process.env.QA_DASHBOARD_ORIGIN || 'http://localhost:5173';
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const title = 'QA "quoted" <b>incident</b>';
  let failAlerts = true;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' };
    if (path.endsWith('/auth/session/')) return route.fulfill({ headers, json: { authenticated: true, user: { id: 1, username: 'qa', email: 'qa@example.test', name: 'QA', role: 'manager', is_staff: true } } });
    if (path.endsWith('/alerts/')) {
      if (failAlerts) return route.fulfill({ status: 503, headers, json: { detail: 'QA temporary failure' } });
      return route.fulfill({ headers, json: [{ id: 1, title, description: '', latitude: 32.0853, longitude: 34.7818, status: 'OPEN', priority: 'HIGH', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', assignments: [] }] });
    }
    if (path.endsWith('/user/')) return route.fulfill({ headers, json: [] });
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(`${origin}/geography`);
  await page.getByRole('alert').waitFor();
  failAlerts = false;
  await page.getByRole('button', { name: 'נסה שוב' }).click();
  await page.getByRole('alert').waitFor({ state: 'hidden' });
  const marker = page.locator('.leaflet-marker-icon span');
  await marker.waitFor({ state: 'visible' });
  assert.equal(await marker.getAttribute('title'), title);
  assert.equal(await marker.locator('b').count(), 0);
  const mapBounds = await page.locator('.leaflet-container').boundingBox();
  assert.ok(mapBounds.width > 1000, `map should use the available desktop width, got ${mapBounds.width}`);
  assert.equal(await page.locator('.leaflet-marker-icon').count(), 1);
  await page.locator('.leaflet-container').click({ position: { x: 100, y: 100 } });
  assert.equal(await page.locator('.leaflet-marker-icon').count(), 1, 'read-only map clicks must not add a selection flag');
  await page.setViewportSize({ width: 390, height: 844 });
  const narrowBounds = await page.locator('.leaflet-container').boundingBox();
  assert.ok(narrowBounds.width > 300 && narrowBounds.x >= 0 && narrowBounds.x + narrowBounds.width <= 390,
    `map should fit the narrow viewport: ${JSON.stringify(narrowBounds)}`);
  await page.getByRole('button', { name: 'פתח תפריט' }).click();
  await page.getByRole('button', { name: /אירוע חדש/ }).click();
  const picker = page.locator('.map-container .leaflet-container');
  await picker.click({ position: { x: 120, y: 120 } });
  assert.notEqual(await page.getByLabel('קו רוחב').inputValue(), '');
  assert.notEqual(await page.getByLabel('קו אורך').inputValue(), '');
  console.log('Dispatcher map width, read-only clicks, retry, literal label, and event picker passed.');
} finally {
  await browser.close();
}
