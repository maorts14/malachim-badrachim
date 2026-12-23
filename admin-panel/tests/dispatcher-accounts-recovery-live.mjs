import assert from 'node:assert/strict';
import { chromium } from 'playwright';

// The API is intercepted; this test does not modify server data.
const browser = await chromium.launch({ headless: true, executablePath: process.env.QA_BROWSER_PATH || undefined });
const origin = process.env.QA_DASHBOARD_ORIGIN || 'http://127.0.0.1:4174';
const person = (id, name, available, active = true) => ({ id, user_id: id + 100, username: name, display_name: name, email: `${name}@example.test`, phone: '', role: 'user', latitude: null, longitude: null, location_updated_at: null, is_available: available, is_active: active });
const existing = [person(2, 'Alpha', true), person(3, 'Beta', false), person(4, 'Gamma', null), person(5, 'Delta', true, false)];
const created = person(6, 'New person', true);
let releaseInitial;
const initialHeld = new Promise(resolve => { releaseInitial = resolve; });
let reads = 0;
let failRole = true;
let accountCreated = false;
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' };
    if (path.endsWith('/auth/session/')) return route.fulfill({ headers, json: { authenticated: true, user: { id: 1, username: 'qa', email: 'qa@example.test', name: 'QA', role: 'manager', is_staff: true } } });
    if (path.endsWith('/user/accounts/')) {
      accountCreated = true;
      return route.fulfill({ headers, json: created });
    }
    if (path.endsWith('/user/2/') && route.request().method() === 'PATCH') {
      if (failRole) return route.fulfill({ status: 503, headers, json: { detail: 'QA role save failed' } });
      return route.fulfill({ headers, json: { ...existing[0], role: 'emergency_dispatcher' } });
    }
    if (path.endsWith('/user/')) {
      reads++;
      if (!accountCreated) { await initialHeld; return route.fulfill({ headers, json: existing }); }
      return route.fulfill({ headers, json: [...existing, created] });
    }
    return route.fulfill({ status: 404, headers, json: {} });
  });
  await page.goto(`${origin}/situation`);
  await page.getByText('יצירת חשבון').click();
  await page.getByLabel('שם', { exact: true }).fill('New person');
  await page.getByLabel('דוא״ל').fill('new@example.test');
  await page.getByLabel('סיסמה ראשונית').fill('testpassword');
  await page.getByRole('button', { name: 'צור חשבון' }).click();
  await page.getByText('Alpha', { exact: true }).waitFor();
  await page.getByText('New person', { exact: true }).waitFor();
  releaseInitial();
  assert.equal(await page.getByText('New person', { exact: true }).count(), 1);
  const status = page.locator('.situation__col-select');
  await status.selectOption({ label: 'מושבת' });
  assert.equal(await page.getByText('Delta', { exact: true }).count(), 1);
  assert.equal(await page.getByText('Alpha', { exact: true }).count(), 0);
  await status.selectOption({ label: 'זמינות לא ידועה' });
  assert.equal(await page.getByText('Gamma', { exact: true }).count(), 1);
  await status.selectOption({ label: 'הכל' });
  await page.getByPlaceholder('חפש איש קשר').fill('alp');
  assert.equal(await page.getByText('Alpha', { exact: true }).count(), 1);
  assert.equal(await page.getByText('Beta', { exact: true }).count(), 0);
  await page.getByPlaceholder('חפש איש קשר').fill('');
  const alpha = page.getByRole('row').filter({ hasText: 'Alpha' });
  await alpha.getByLabel('תפקיד של Alpha').selectOption('emergency_dispatcher');
  await alpha.getByRole('button', { name: 'שמירת תפקיד' }).click();
  await page.getByRole('alert').waitFor();
  failRole = false;
  await alpha.getByRole('button', { name: 'שמירת תפקיד' }).click();
  await page.getByRole('alert').waitFor({ state: 'hidden' });
  assert.equal(await alpha.getByLabel('תפקיד של Alpha').inputValue(), 'emergency_dispatcher');
  console.log('PASS: create during initial loading, status/search filters and role save failure/retry.');
} finally {
  releaseInitial();
  await browser.close();
}
