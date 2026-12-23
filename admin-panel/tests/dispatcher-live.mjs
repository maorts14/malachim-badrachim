// Local end-to-end test. Set QA_BROWSER_USER, QA_BROWSER_PASSWORD,
// QA_VOLUNTEER_EMAIL and optionally QA_BROWSER_PATH before running.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';

const { QA_BROWSER_USER, QA_BROWSER_PASSWORD, QA_VOLUNTEER_EMAIL, QA_BROWSER_PATH } = process.env;
if (!QA_BROWSER_USER || !QA_BROWSER_PASSWORD || !QA_VOLUNTEER_EMAIL) {
  throw new Error('QA browser credentials and volunteer email are required.');
}

const title = `QA browser dispatch ${Date.now()}`;
const browser = await chromium.launch({ headless: true, executablePath: QA_BROWSER_PATH || undefined });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('requestfailed', (request) => console.error(`Request failed: ${new URL(request.url()).pathname} (${request.failure()?.errorText})`));
  page.on('pageerror', (error) => console.error(`Page error: ${error.message}`));
  page.on('response', (response) => {
    if (response.request().method() === 'POST') console.log(`POST ${new URL(response.url()).pathname}: ${response.status()}`);
  });
  await page.goto('http://localhost:5173/');
  await page.getByPlaceholder('you@example.com').fill(QA_BROWSER_USER);
  await page.locator('input[type=password]').fill(QA_BROWSER_PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  try {
    await page.waitForURL('**/events-table');
  } catch (error) {
    const errorBox = page.locator('.login-error');
    console.error(`Sign-in error: ${await errorBox.count() ? await errorBox.textContent() : 'none'}`);
    throw error;
  }
  if (process.env.QA_LOCATION_TITLE) {
    const row = page.getByRole('row').filter({ hasText: process.env.QA_LOCATION_TITLE });
    await row.getByRole('button', { name: 'שבץ' }).click();
    const dialog = page.getByRole('dialog');
    const responder = dialog.locator('label.responder-option').filter({ hasText: QA_VOLUNTEER_EMAIL });
    await responder.getByText('0.0 ק״מ בקו אווירי').waitFor();
    const run = (...args) => execFileSync(process.env.QA_ADB_PATH, ['-s', process.env.QA_ANDROID_SERIAL, ...args], { encoding: 'utf8' });
    try {
      run('emu', 'geo', 'fix', '35.22', '31.80');
      await responder.getByText('1.1 ק״מ בקו אווירי').waitFor({ timeout: 60000 });
      await dialog.getByLabel('מרחק מרבי בקו אווירי').selectOption('1');
      await responder.waitFor({ state: 'hidden' });
      await dialog.getByLabel('מרחק מרבי בקו אווירי').selectOption('5');
      await responder.waitFor({ state: 'visible' });
      await dialog.getByLabel('מרחק מרבי בקו אווירי').selectOption('1');
    } finally {
      run('emu', 'geo', 'fix', '35.22', '31.79');
    }
    await responder.getByText('0.0 ק״מ בקו אווירי').waitFor({ timeout: 60000 });
    console.log('Open picker reflected simulated GPS movement, radius filtering and restoration.');
  } else if (process.env.QA_AVAILABILITY_TITLE) {
    const row = page.getByRole('row').filter({ hasText: process.env.QA_AVAILABILITY_TITLE });
    await row.getByRole('button', { name: 'שבץ' }).click();
    const dialog = page.getByRole('dialog');
    const responder = dialog.locator('label.responder-option').filter({ hasText: QA_VOLUNTEER_EMAIL });
    await responder.locator('small').filter({ hasText: 'זמין/ה' }).waitFor();
    await responder.getByRole('checkbox').check();
    const run = (...args) => execFileSync(process.env.QA_ADB_PATH, ['-s', process.env.QA_ANDROID_SERIAL, ...args], { encoding: 'utf8' });
    const switchNode = () => {
      const result = run('shell', 'uiautomator', 'dump', '/sdcard/window.xml');
      if (!result.includes('UI hierchary dumped')) throw new Error('Android UI dump failed.');
      const xml = run('shell', 'cat', '/sdcard/window.xml');
      const node = xml.match(/<node[^>]*class="android\.widget\.Switch"[^>]*>/)?.[0];
      if (!node) throw new Error('Availability switch not found.');
      return node;
    };
    const tapSwitch = (node) => {
      const b = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
      if (!b) throw new Error('Availability switch bounds not found.');
      run('shell', 'input', 'tap', String(Math.floor((+b[1] + +b[3]) / 2)), String(Math.floor((+b[2] + +b[4]) / 2)));
    };
    const initial = switchNode();
    if (!initial.includes('checked="true"')) throw new Error('QA volunteer must initially be available.');
    try {
      tapSwitch(initial);
      await responder.locator('small').filter({ hasText: 'לא זמין/ה' }).waitFor({ timeout: 30000 });
      await dialog.getByText(/זמינות אינה מסומנת כפעילה עבור 1/).waitFor();
      assert.equal(await responder.getByRole('checkbox').isChecked(), true);
    } finally {
      const current = switchNode();
      if (current.includes('checked="false"')) tapSwitch(current);
    }
    await responder.locator('small').filter({ hasText: /· זמין\/ה$/ }).waitFor({ timeout: 30000 });
    await dialog.getByText(/זמינות אינה מסומנת כפעילה עבור 1/).waitFor({ state: 'hidden' });
    console.log('Open picker reflected Android availability changes and restoration.');
  } else if (process.env.QA_ACCEPT_TITLE) {
    const row = page.getByRole('row').filter({ hasText: process.env.QA_ACCEPT_TITLE });
    await row.getByText(/ממתין למענה/).waitFor();
    const adb = process.env.QA_ADB_PATH;
    const serial = process.env.QA_ANDROID_SERIAL;
    if (!adb || !serial) throw new Error('Android serial and adb path are required.');
    const run = (...args) => execFileSync(adb, ['-s', serial, ...args], { encoding: 'utf8' });
    const dump = () => {
      const result = run('shell', 'uiautomator', 'dump', '/sdcard/window.xml');
      if (!result.includes('UI hierchary dumped')) throw new Error('Android UI dump failed.');
      return run('shell', 'cat', '/sdcard/window.xml');
    };
    const tapNode = (node) => {
      const bounds = node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
      if (!bounds) throw new Error('Required Android control not found.');
      run('shell', 'input', 'tap', String(Math.floor((+bounds[1] + +bounds[3]) / 2)), String(Math.floor((+bounds[2] + +bounds[4]) / 2)));
    };
    const xml = dump();
    const node = xml.match(/<node[^>]*>/g)?.find((element) => element.includes(process.env.QA_ACCEPT_TITLE));
    tapNode(node);
    let detail = '';
    for (let i = 0; i < 10 && !detail.includes('content-desc="אני מגיע/ה"'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      detail = dump();
    }
    if (!detail.includes(process.env.QA_ACCEPT_TITLE)) throw new Error('Unexpected incident detail on Android.');
    tapNode(detail.match(/<node[^>]*content-desc="אני מגיע\/ה"[^>]*>/)?.[0]);
    await row.getByText(/אישר הגעה/).waitFor({ timeout: 25000 });
    console.log('Open browser displayed the Android volunteer acceptance.');
  } else if (process.env.QA_CLOSE_TITLE || process.env.QA_CANCEL_TITLE) {
    const cancel = Boolean(process.env.QA_CANCEL_TITLE);
    const row = page.getByRole('row').filter({ hasText: process.env.QA_CANCEL_TITLE || process.env.QA_CLOSE_TITLE });
    page.once('dialog', (dialog) => dialog.accept());
    const response = page.waitForResponse((item) => item.request().method() === 'PATCH' && /\/api\/alerts\/\d+\/$/.test(new URL(item.url()).pathname));
    await row.getByRole('button', { name: cancel ? 'בטל אירוע' : 'סגור' }).click();
    assert.equal((await response).status(), 200);
    await row.getByText(cancel ? 'בוטל' : 'טופל', { exact: true }).waitFor();
    console.log(cancel ? 'Browser cancelled the local QA incident.' : 'Browser closed the local QA incident.');
  } else if (process.env.QA_VERIFY_TITLE) {
    const verifiedRow = page.getByRole('row').filter({ hasText: process.env.QA_VERIFY_TITLE });
    await verifiedRow.getByText('התקבל', { exact: true }).waitFor();
    console.log('Browser displays the volunteer acceptance.');
  } else {
  await page.getByRole('button', { name: /אירוע חדש/ }).click();
  await page.getByLabel('כותרת האירוע').fill(title);
  await page.getByLabel('קו רוחב').fill('31.79');
  await page.getByLabel('קו אורך').fill('35.22');
  const form = page.locator('form.modal');
  const invalidFields = await form.locator(':invalid').evaluateAll((elements) => elements.map((element) => element.getAttribute('aria-label') || element.id));
  assert.deepEqual(invalidFields, [], `Invalid incident fields: ${invalidFields.join(', ')}`);
  const [created] = await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/api/alerts/') && response.request().method() === 'POST', { timeout: 15000 }),
    page.getByRole('button', { name: 'צור אירוע' }).click({ timeout: 10000 }),
  ]);
  assert.equal(created.status(), 201);
  const row = page.getByRole('row').filter({ hasText: title });
  await row.waitFor();
  const alertsResponse = await page.request.get('http://localhost:8004/api/alerts/');
  assert.equal(alertsResponse.status(), 200);
  const incident = (await alertsResponse.json()).find((item) => item.title === title);
  assert.ok(incident, 'Created incident was not found after navigation');
  await row.getByRole('button', { name: 'שבץ' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('מרחק מרבי בקו אווירי').selectOption('5');
  await dialog.getByLabel('רק מי שסימנו שהם זמינים').check();
  const responder = dialog.locator('label.responder-option').filter({ hasText: QA_VOLUNTEER_EMAIL });
  await responder.getByRole('checkbox').check();
  const dispatchResponse = page.waitForResponse((response) => response.url().endsWith(`/api/alerts/${incident.id}/dispatch/`) && response.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'שיבוץ נבחרים' }).click();
  const dispatched = await dispatchResponse;
  assert.equal(dispatched.status(), 200);
  const result = await dispatched.json();
  assert.equal(result.assignments.length, 1);
  assert.equal(result.assignments[0].username, QA_VOLUNTEER_EMAIL);
  await page.getByText(/לא התקבל אישור שההתראה הוצגה/).waitFor();
  console.log(`Browser created and assigned local QA incident ${incident.id}.`);
  }
} finally {
  await browser.close();
}
