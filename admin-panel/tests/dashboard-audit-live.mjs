// Uses a dedicated local QA manager and two QA incidents supplied by the caller.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const { QA_BROWSER_USER, QA_BROWSER_PASSWORD, QA_BROWSER_PATH, QA_DASH_PREFIX } = process.env;
if (!QA_BROWSER_USER || !QA_BROWSER_PASSWORD || !QA_DASH_PREFIX) throw new Error('Local QA credentials and incident prefix are required.');
const browser = await chromium.launch({ headless: true, executablePath: QA_BROWSER_PATH || undefined });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.goto('http://localhost:5173/');
  await page.getByPlaceholder('you@example.com').fill(QA_BROWSER_USER);
  await page.locator('input[type=password]').fill(QA_BROWSER_PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL('**/events-table');
  const search = page.getByLabel('חיפוש אירוע');
  await search.fill(QA_DASH_PREFIX);
  const table = page.locator('.event-table');
  await table.getByText(`${QA_DASH_PREFIX} Alpha`).waitFor();
  assert.equal(await table.locator('tbody tr').count(), 2);
  const filters = table.locator('thead select');
  await filters.nth(0).selectOption('OPEN');
  assert.equal(await table.locator('tbody tr').count(), 1);
  assert.equal(await table.getByText(`${QA_DASH_PREFIX} Alpha`).count(), 1);
  await filters.nth(1).selectOption('LOW');
  assert.equal(await table.locator('tbody tr').count(), 0);
  assert.equal(await page.getByText('לא נמצאו אירועים התואמים לסינון.').count(), 1);
  console.log('Search, combined status/priority filtering and no-match feedback passed.');
  await filters.nth(0).selectOption('ALL');
  await filters.nth(1).selectOption('ALL');

  let failNext = true;
  await page.route('**/api/alerts/', async route => {
    if (failNext) { failNext = false; await route.fulfill({ status: 503, json: { detail: 'QA temporary failure' } }); }
    else await route.continue();
  });
  await page.getByRole('button', { name: 'רענן', exact: true }).click();
  await page.getByRole('alert').waitFor();
  assert.equal(await page.getByText('ייתכן שרשימת האירועים אינה מעודכנת.').count(), 1);
  assert.equal(await table.getByText(`${QA_DASH_PREFIX} Alpha`).count(), 1);
  assert.equal(await table.getByRole('row').filter({ hasText: `${QA_DASH_PREFIX} Alpha` }).getByRole('button', { name: 'שבץ' }).isDisabled(), true);
  await page.getByRole('button', { name: 'נסה שוב' }).click();
  await page.getByRole('alert').waitFor({ state: 'hidden' });
  assert.equal(await table.getByRole('row').filter({ hasText: `${QA_DASH_PREFIX} Alpha` }).getByRole('button', { name: 'שבץ' }).isEnabled(), true);
  console.log('Temporary incident-list failure and retry passed.');

  for (const [label, path] of [['מצב', '/situation'], ['מפה', '/geography'], ['צ׳אט', '/chat'], ['PTT', '/ptt'], ['אירועים', '/events-table']]) {
    await page.getByRole('link', { name: label, exact: true }).click();
    await page.waitForURL(`**${path}`);
  }
  console.log('All five primary navigation links passed.');
  await page.getByRole('link', { name: 'מצב', exact: true }).click();
  await page.getByText('יצירת חשבון').click();
  await page.getByLabel('שם', { exact: true }).fill('QA duplicate');
  await page.getByLabel('דוא״ל').fill(QA_BROWSER_USER);
  await page.getByLabel('סיסמה ראשונית').fill(QA_BROWSER_PASSWORD);
  const request = page.waitForResponse(response => response.url().endsWith('/api/user/accounts/') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'צור חשבון' }).click();
  assert.equal((await request).status(), 400);
  await page.getByRole('alert').waitFor();
  await page.getByText('An account with this email already exists.').waitFor();
  assert.equal(await page.getByLabel('דוא״ל').getAttribute('aria-invalid'), 'true');
  await page.getByLabel('דוא״ל').fill('new@example.test');
  assert.equal(await page.getByText('An account with this email already exists.').count(), 0);
  console.log('Duplicate email displays and clears field-level validation.');
  await page.getByLabel('דוא״ל').fill(`${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(26)}.com`);
  const longEmailRequest = page.waitForResponse(response => response.url().endsWith('/api/user/accounts/') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'צור חשבון' }).click();
  assert.equal((await longEmailRequest).status(), 400);
  await page.locator('#account-email-error').waitFor();
  assert.equal(await page.getByLabel('דוא״ל').getAttribute('aria-invalid'), 'true');
  console.log('Overlong email displays field-level validation.');
} finally {
  await browser.close();
}
