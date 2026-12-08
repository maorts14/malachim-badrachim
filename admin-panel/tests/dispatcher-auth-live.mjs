// Local-only dispatcher auth journey. Creates and removes a disposable manager.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const suffix = randomBytes(8).toString('hex');
const username = `qa-auth-${suffix}@example.test`;
const password = `QA-${randomBytes(18).toString('hex')}`;
const root = new URL('../..', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');
const docker = (code) => execFileSync('docker', ['compose', '-f', 'docker-compose.local.yml', 'exec', '-T', 'backend', 'python', 'manage.py', 'shell', '-c', code], { cwd: root, stdio: 'pipe' });
const literal = JSON.stringify;
const origin = process.env.QA_DASHBOARD_ORIGIN || 'http://localhost:4173';

let browser;
try {
  docker(`from django.contrib.auth.models import User; u=User.objects.create_user(username=${literal(username)},email=${literal(username)},password=${literal(password)},is_staff=True); p=u.userprofile; p.role='manager'; p.save(update_fields=['role'])`);
  browser = await chromium.launch({ headless: true, executablePath: process.env.QA_BROWSER_PATH || undefined });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.goto(`${origin}/events-table`);
  await page.waitForURL(`${origin}/`);
  await page.getByPlaceholder('you@example.com').fill(username);
  await page.locator('input[type=password]').fill('wrong-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.locator('.login-error').waitFor();
  await page.locator('input[type=password]').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL('**/events-table');
  await page.reload();
  await page.getByRole('button', { name: 'חשבון', exact: true }).first().waitFor();
  await page.getByRole('link', { name: /מפה/ }).click();
  await page.waitForURL('**/geography');
  await page.getByRole('button', { name: 'חשבון', exact: true }).first().click();
  let failedOnce = false;
  await page.route('**/api/auth/session/logout/', async route => {
    if (failedOnce) return route.continue();
    failedOnce = true;
    await route.fulfill({ status: 503, headers: { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' }, json: { detail: 'Simulated outage' } });
  });
  await page.getByRole('button', { name: 'התנתקות', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'לא ניתן להתנתק' }).waitFor();
  assert.match(page.url(), /\/geography$/);
  const loggedOut = page.waitForResponse(response => response.url().includes('/api/auth/session/logout/') && response.status() === 204);
  await page.getByRole('button', { name: 'התנתקות', exact: true }).click();
  await loggedOut;
  await page.waitForURL(`${origin}/`);
  await page.goto(`${origin}/events-table`);
  await page.waitForURL(`${origin}/`);
  await page.getByPlaceholder('you@example.com').fill(username);
  await page.locator('input[type=password]').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL('**/events-table');
  const denyAlerts = route => route.fulfill({ status: 403, headers: { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' }, json: { detail: 'Forbidden' } });
  await page.route('**/api/alerts/', denyAlerts);
  await page.getByRole('link', { name: /מפה/ }).click();
  await page.getByRole('alert').waitFor();
  assert.match(page.url(), /\/geography$/, 'an ordinary permission error must not log out an active session');
  await page.unroute('**/api/alerts/', denyAlerts);
  await page.context().clearCookies({ name: 'sessionid' });
  await page.getByRole('link', { name: /אירועים/ }).click();
  await page.waitForURL(`${origin}/`, { timeout: 10000 });
  console.log('Dispatcher login failure/retry, session reload, navigation, logout failure/retry, protected route, active-session 403 and expiry passed.');
} finally {
  if (browser) await browser.close();
  docker(`from django.contrib.auth.models import User; User.objects.filter(username=${literal(username)}).delete()`);
}
