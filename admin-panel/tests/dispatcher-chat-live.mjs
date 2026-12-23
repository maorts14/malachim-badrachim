// Local-only incident chat test. Set QA_BROWSER_USER, QA_BROWSER_PASSWORD,
// QA_INCIDENT_TITLE, QA_CHAT_TEXT, and optionally QA_BROWSER_PATH.
// QA_CHAT_MODE=verify checks for an existing reply instead of sending.
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';

const { QA_BROWSER_USER, QA_BROWSER_PASSWORD, QA_BROWSER_PATH, QA_INCIDENT_TITLE, QA_CHAT_TEXT, QA_CHAT_MODE } = process.env;
if (!QA_BROWSER_USER || !QA_BROWSER_PASSWORD || !QA_INCIDENT_TITLE || !QA_CHAT_TEXT) {
  throw new Error('QA browser credentials, incident title, and chat text are required.');
}
const browser = await chromium.launch({ headless: true, executablePath: QA_BROWSER_PATH || undefined });
let restoreAndroidNetwork = false;
const androidAdb = (...args) => execFileSync(process.env.QA_ADB_PATH, ['-s', process.env.QA_ANDROID_SERIAL, ...args], { encoding: 'utf8' });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.goto('http://localhost:5173/');
  await page.getByPlaceholder('you@example.com').fill(QA_BROWSER_USER);
  await page.locator('input[type=password]').fill(QA_BROWSER_PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL('**/events-table');
  await page.goto('http://localhost:5173/chat');
  await page.getByRole('button', { name: new RegExp(QA_INCIDENT_TITLE) }).click();
  const receivedIds = [];
  const sentIds = [];
  if (QA_CHAT_MODE === 'lost-response') {
    await page.route('**/api/message/', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      sentIds.push(route.request().postDataJSON().client_message_id);
      const response = await route.fetch();
      if (!response.ok()) throw new Error(`Message request failed: ${response.status()}`);
      receivedIds.push((await response.json()).id);
      if (receivedIds.length === 1) await route.abort('failed');
      else await route.fulfill({ response });
    });
  }
  const androidDump = () => {
    if (!process.env.QA_ADB_PATH || !process.env.QA_ANDROID_SERIAL) throw new Error('Android mode requires adb and a serial.');
    const args = ['-s', process.env.QA_ANDROID_SERIAL];
    const runAdb = (...rest) => execFileSync(process.env.QA_ADB_PATH, [...args, ...rest], { encoding: 'utf8' });
    const result = runAdb('shell', 'uiautomator', 'dump', '/sdcard/window.xml');
    if (!result.includes('UI hierchary dumped')) throw new Error(`UI dump failed: ${result}`);
    return runAdb('shell', 'cat', '/sdcard/window.xml');
  };
  const tapAndroidNode = (xml, pattern) => {
    const node = xml.match(pattern)?.[0];
    const bounds = node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!bounds) throw new Error('Required Android control not found.');
    androidAdb('shell', 'input', 'tap', String(Math.floor((+bounds[1] + +bounds[3]) / 2)), String(Math.floor((+bounds[2] + +bounds[4]) / 2)));
  };
  if (QA_CHAT_MODE === 'live-mobile' || QA_CHAT_MODE === 'offline-mobile' || QA_CHAT_MODE === 'offline-draft') {
    const xml = androidDump();
    if (!xml.includes(QA_INCIDENT_TITLE) || xml.includes(QA_CHAT_TEXT)) throw new Error('Android is not on the expected chat or message already exists.');
  }
  if (QA_CHAT_MODE === 'offline-mobile' || QA_CHAT_MODE === 'offline-draft') {
    const wifi = androidAdb('shell', 'cmd', 'wifi', 'status');
    const mobile = androidAdb('shell', 'settings', 'get', 'global', 'mobile_data').trim();
    if (!wifi.includes('Wifi is enabled') || mobile !== '1') throw new Error('Expected Wi-Fi and mobile data enabled before the test.');
    restoreAndroidNetwork = true;
    androidAdb('shell', 'svc', 'wifi', 'disable');
    androidAdb('shell', 'svc', 'data', 'disable');
    const deadline = Date.now() + 15000;
    let offline = false;
    while (Date.now() < deadline && !offline) {
      offline = /Active default network: (none|null)/i.test(androidAdb('shell', 'dumpsys', 'connectivity'));
      if (!offline) await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    if (!offline) throw new Error('Android did not lose its default network.');
  }
  if (QA_CHAT_MODE === 'lost-response') {
    await page.getByLabel('תוכן ההודעה').fill(QA_CHAT_TEXT);
    await page.getByRole('button', { name: 'שליחת הודעה' }).click();
    await page.locator('.gc-error').waitFor();
    if (await page.getByLabel('תוכן ההודעה').inputValue() !== QA_CHAT_TEXT) throw new Error('Failed draft was not retained.');
    await page.getByRole('button', { name: 'שליחת הודעה' }).click();
    const deadline = Date.now() + 15000;
    while (receivedIds.length < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
    if (sentIds.length !== 2 || !sentIds[0] || sentIds[0] !== sentIds[1] || receivedIds[0] !== receivedIds[1]) {
      throw new Error('Retry did not return the original message.');
    }
  } else if (QA_CHAT_MODE === 'offline-draft') {
    if (!/^[A-Za-z0-9 ]+$/.test(QA_CHAT_TEXT)) throw new Error('Android draft must be alphanumeric.');
    tapAndroidNode(androidDump(), /<node[^>]*class="android\.widget\.EditText"[^>]*>/);
    androidAdb('shell', 'input', 'text', QA_CHAT_TEXT.replaceAll(' ', '%s'));
    tapAndroidNode(androidDump(), /<node[^>]*content-desc="שליחת הודעה"[^>]*>/);
    const deadline = Date.now() + 30000;
    let xml = '';
    while (Date.now() < deadline && !xml.includes('שליחת ההודעה נכשלה')) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      xml = androidDump();
    }
    if (!xml.includes('שליחת ההודעה נכשלה') || !xml.includes(`text="${QA_CHAT_TEXT}"`)) throw new Error('Android did not retain the failed draft and show a send error.');
    if (await page.getByText(QA_CHAT_TEXT, { exact: true }).count()) throw new Error('Offline message unexpectedly reached the dispatcher.');
    androidAdb('shell', 'svc', 'data', 'enable');
    androidAdb('shell', 'svc', 'wifi', 'enable');
    restoreAndroidNetwork = false;
    const networkDeadline = Date.now() + 30000;
    while (Date.now() < networkDeadline && /Active default network: (none|null)/i.test(androidAdb('shell', 'dumpsys', 'connectivity'))) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    tapAndroidNode(androidDump(), /<node[^>]*content-desc="שליחת הודעה"[^>]*>/);
  } else if (QA_CHAT_MODE === 'live-android') {
    const adb = process.env.QA_ADB_PATH;
    const serial = process.env.QA_ANDROID_SERIAL;
    if (!adb || !serial || !/^[A-Za-z0-9 ]+$/.test(QA_CHAT_TEXT)) {
      throw new Error('Live Android mode requires adb, a serial, and alphanumeric message text.');
    }
    const runAdb = (...args) => execFileSync(adb, ['-s', serial, ...args], { encoding: 'utf8' });
    const dump = () => {
      const result = runAdb('shell', 'uiautomator', 'dump', '/sdcard/window.xml');
      if (!result.includes('UI hierchary dumped')) throw new Error(`UI dump failed: ${result}`);
      return runAdb('shell', 'cat', '/sdcard/window.xml');
    };
    const tapNode = (xml, pattern) => {
      const node = xml.match(pattern)?.[0];
      const bounds = node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
      if (!bounds) throw new Error('Required Android control not found.');
      runAdb('shell', 'input', 'tap', String(Math.floor((+bounds[1] + +bounds[3]) / 2)), String(Math.floor((+bounds[2] + +bounds[4]) / 2)));
    };
    if (await page.getByText(QA_CHAT_TEXT, { exact: true }).count()) throw new Error('Message already exists; use a unique text.');
    let xml = dump();
    if (!xml.includes(QA_INCIDENT_TITLE)) throw new Error('Android is not showing the expected incident chat.');
    tapNode(xml, /<node[^>]*class="android\.widget\.EditText"[^>]*>/);
    runAdb('shell', 'input', 'text', QA_CHAT_TEXT.replaceAll(' ', '%s'));
    xml = dump();
    if (!xml.includes(QA_CHAT_TEXT)) throw new Error('Android draft was not entered.');
    tapNode(xml, /<node[^>]*content-desc="שליחת הודעה"[^>]*>/);
  } else if (QA_CHAT_MODE !== 'verify') {
    await page.getByLabel('תוכן ההודעה').fill(QA_CHAT_TEXT);
    await page.getByRole('button', { name: 'שליחת הודעה' }).click();
  }
  await page.getByText(QA_CHAT_TEXT, { exact: true }).waitFor({ timeout: 20000 });
  if (QA_CHAT_MODE === 'offline-mobile') {
    await new Promise((resolve) => setTimeout(resolve, 8000));
    const xml = androidDump();
    if (xml.includes(QA_CHAT_TEXT)) throw new Error('Message unexpectedly appeared while Android had no default network.');
    if (!xml.includes('לא ניתן לטעון הודעות')) throw new Error('Android did not show the offline load error.');
    androidAdb('shell', 'svc', 'data', 'enable');
    androidAdb('shell', 'svc', 'wifi', 'enable');
    restoreAndroidNetwork = false;
  }
  if (QA_CHAT_MODE === 'live-mobile' || QA_CHAT_MODE === 'offline-mobile') {
    const deadline = Date.now() + 40000;
    let received = false;
    while (Date.now() < deadline && !received) {
      received = androidDump().includes(QA_CHAT_TEXT);
      if (!received) await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    if (!received) throw new Error('Open Android chat did not display the new message.');
  }
  console.log(QA_CHAT_MODE === 'lost-response' ? 'Browser retry returned the original message after a lost response.' : QA_CHAT_MODE === 'offline-draft' ? 'Android retained the failed offline draft and sent it after reconnecting.' : QA_CHAT_MODE === 'offline-mobile' ? 'Android showed an offline error and received the message after reconnecting.' : QA_CHAT_MODE === 'live-android' ? 'Open browser displayed the Android reply without refresh.' : QA_CHAT_MODE === 'live-mobile' ? 'Open Android chat displayed the browser message without refresh.' : QA_CHAT_MODE === 'verify' ? 'Browser displayed QA reply.' : 'Browser sent and displayed QA message.');
} finally {
  if (restoreAndroidNetwork) {
    androidAdb('shell', 'svc', 'data', 'enable');
    androidAdb('shell', 'svc', 'wifi', 'enable');
  }
  await browser.close();
}
