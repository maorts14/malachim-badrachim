// Local-only test of dispatcher group management and Android membership refresh.
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const { QA_BROWSER_USER, QA_BROWSER_PASSWORD, QA_BROWSER_PATH, QA_ADB_PATH, QA_ANDROID_SERIAL, QA_VOLUNTEER_LABEL } = process.env;
if (!QA_BROWSER_USER || !QA_BROWSER_PASSWORD || !QA_ADB_PATH || !QA_ANDROID_SERIAL || !QA_VOLUNTEER_LABEL) throw new Error('Local QA credentials and emulator settings are required.');
const title = `QA group browser ${Date.now()}`;
const renamed = `${title} edited`;
const browser = await chromium.launch({ headless: true, executablePath: QA_BROWSER_PATH || undefined,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const run = (...args) => execFileSync(QA_ADB_PATH, ['-s', QA_ANDROID_SERIAL, ...args], { encoding: 'utf8' });
const dump = () => {
  const result = run('shell', 'uiautomator', 'dump', '/sdcard/window.xml');
  if (!result.includes('UI hierchary dumped')) throw new Error('Android UI dump failed.');
  return run('shell', 'cat', '/sdcard/window.xml');
};
const tap = (node) => {
  const bounds = node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
  if (!bounds) throw new Error('Android control not found.');
  run('shell', 'input', 'tap', String(Math.floor((+bounds[1] + +bounds[3]) / 2)), String(Math.floor((+bounds[2] + +bounds[4]) / 2)));
};
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['microphone'] });
  const page = await context.newPage();
  await page.route('**/api/group/*/ptt-token/', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (response.ok()) body.url = 'ws://localhost:7880';
    await route.fulfill({ response, json: body });
  });
  await page.goto('http://localhost:5173/');
  await page.getByPlaceholder('you@example.com').fill(QA_BROWSER_USER);
  await page.locator('input[type=password]').fill(QA_BROWSER_PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL('**/events-table');
  await page.goto('http://localhost:5173/ptt');
  await page.getByPlaceholder('שם קבוצה חדשה').fill(title);
  const created = page.waitForResponse((response) => response.url().endsWith('/api/group/') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'צור קבוצה' }).click();
  assert.equal((await created).status(), 201);
  await page.waitForFunction((name) => {
    const input = document.querySelector('input[aria-label="שם הקבוצה"]');
    return input instanceof HTMLInputElement && input.value === name && !input.disabled;
  }, title);
  await page.getByLabel('שם הקבוצה').fill(renamed);
  const checkbox = page.locator('.ptt__manage label').filter({ hasText: QA_VOLUNTEER_LABEL }).getByRole('checkbox');
  await checkbox.check();
  const added = page.waitForResponse((response) => /\/api\/group\/\d+\/$/.test(new URL(response.url()).pathname) && response.request().method() === 'PATCH');
  await page.getByRole('button', { name: 'שמור חברים ושם' }).click();
  const addedResponse = await added;
  assert.equal(addedResponse.status(), 200);
  const savedGroup = await addedResponse.json();
  assert.equal(savedGroup.name, renamed);
  assert.equal(savedGroup.members.length, 1);
  await page.getByRole('button', { name: new RegExp(renamed) }).waitFor();

  let xml = dump();
  tap(xml.match(/<node[^>]*content-desc="קשר"[^>]*clickable="true"[^>]*>/)?.[0]);
  for (let attempt = 0; attempt < 12; attempt++) {
    xml = dump();
    if (xml.includes(`content-desc="${renamed}"`)) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  const groupNode = xml.match(/<node[^>]*>/g)?.find((node) => node.includes(`content-desc="${renamed}"`));
  tap(groupNode);
  xml = dump();
  tap(xml.match(/<node[^>]*content-desc="התחבר\/י לקשר"[^>]*>/)?.[0]);
  let connected = false;
  for (let attempt = 0; attempt < 15; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    xml = dump();
    if (xml.includes('&#10;מחובר/ת')) { connected = true; break; }
  }
  if (!connected || !xml.includes(`קבוצת ${renamed}`)) throw new Error('Android did not connect to the new group.');

  await page.getByRole('button', { name: 'התחבר/י לקשר' }).click();
  await page.getByRole('button', { name: 'נתק/י קשר' }).waitFor({ timeout: 30000 });
  await checkbox.uncheck();
  await page.getByText(/חברים שהוסרו עשויים להתחבר מחדש/).waitFor();
  const removed = page.waitForResponse((response) => /\/api\/group\/\d+\/$/.test(new URL(response.url()).pathname) && response.request().method() === 'PATCH');
  await page.getByRole('button', { name: 'שמור חברים ושם' }).click();
  assert.equal((await removed).status(), 200);
  await page.getByRole('button', { name: 'נתק/י קשר' }).waitFor({ timeout: 30000 });
  let removedFromAndroid = false;
  for (let attempt = 0; attempt < 24; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    xml = dump();
    if (!xml.includes(`קבוצת ${renamed}`) && !xml.includes(`content-desc="${renamed}"`) && xml.includes('לא מחובר/ת')) {
      removedFromAndroid = true;
      break;
    }
  }
  if (!removedFromAndroid) throw new Error('Android did not leave the removed group.');
  console.log('Browser created and edited a group; removal disconnected Android while the manager stayed connected.');
} finally {
  await browser.close();
}
