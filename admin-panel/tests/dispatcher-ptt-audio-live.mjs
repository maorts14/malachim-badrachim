// Local-only: send a generated audio file from Chrome to the Android QA room.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { QA_BROWSER_USER, QA_BROWSER_PASSWORD, QA_BROWSER_PATH, QA_PYTHON, QA_ADB_PATH, QA_ANDROID_SERIAL } = process.env;
if (!QA_BROWSER_USER || !QA_BROWSER_PASSWORD || !QA_PYTHON || !QA_ADB_PATH || !QA_ANDROID_SERIAL) throw new Error('Local QA credentials and emulator tooling are required.');
const path = join(tmpdir(), `rescue-qa-tone-${process.pid}.wav`);
const sampleRate = 48000;
const count = sampleRate * 2;
const wav = Buffer.alloc(44 + count * 2);
wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(sampleRate, 24); wav.writeUInt32LE(sampleRate * 2, 28);
wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(count * 2, 40);
for (let i = 0; i < count; i++) wav.writeInt16LE(Math.round(12000 * Math.sin(2 * Math.PI * 700 * i / sampleRate)), 44 + i * 2);
writeFileSync(path, wav);
let browser;
let monitor;
try {
  browser = await chromium.launch({ headless: true, executablePath: QA_BROWSER_PATH || undefined,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${path}`] });
  const context = await browser.newContext({ permissions: ['microphone'] });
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
  await page.getByRole('button', { name: /QA mobile PTT/ }).click();
  await page.getByRole('button', { name: 'התחבר/י לקשר' }).click();
  const talk = page.getByRole('button', { name: /לחצו והחזיקו כדי לדבר/ });
  await talk.waitFor({ timeout: 30000 });
  monitor = spawn(QA_PYTHON, ['../docs/testing/emulator-speaker-monitor.py', QA_ADB_PATH, QA_ANDROID_SERIAL], { stdio: ['pipe', 'pipe', 'inherit'], env: process.env });
  const lines = createInterface({ input: monitor.stdout });
  let ready;
  const readyPromise = new Promise((resolve) => { ready = resolve; });
  lines.on('line', (line) => { if (line === 'READY') ready(); else console.log(line); });
  const done = new Promise((resolve, reject) => {
    monitor.on('error', reject);
    monitor.on('exit', (code) => code === 0 ? resolve() : reject(new Error(`Speaker monitor failed (${code})`)));
  });
  await Promise.race([readyPromise, done.then(() => { throw new Error('Monitor stopped before ready'); })]);
  const bounds = await talk.boundingBox();
  if (!bounds) throw new Error('Talk control is not visible');
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  monitor.stdin.write('PRESS\n');
  await page.mouse.down();
  await page.getByRole('button', { name: /משדר\/ת/ }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(5000);
  await page.mouse.up();
  monitor.stdin.write('RELEASE\n');
  await page.waitForTimeout(3500);
  monitor.stdin.end('STOP\n');
  await done;
  console.log('Browser tone reached Android and stopped after release.');
} finally {
  if (monitor && monitor.exitCode === null) monitor.kill();
  if (browser) await browser.close();
  unlinkSync(path);
}
