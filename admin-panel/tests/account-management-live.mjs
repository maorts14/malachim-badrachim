// Local-only manager journey. Creates and removes two uniquely named QA users.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const suffix = randomBytes(8).toString('hex');
const manager = `qa-account-manager-${suffix}@example.test`;
const volunteer = `qa-account-volunteer-${suffix}@example.test`;
const name = `QA Account ${suffix}`;
const password = `QA-${randomBytes(18).toString('hex')}`;
const root = new URL('../..', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');
const docker = (code) => execFileSync('docker', ['compose', '-f', 'docker-compose.local.yml', 'exec', '-T', 'backend', 'python', 'manage.py', 'shell', '-c', code], { cwd: root, stdio: 'pipe' });
const json = (s) => JSON.stringify(s);
const api = async (path, body, token) => {
  const response = await fetch(`http://localhost:8004/api/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  return response;
};

let browser;
try {
  docker(`from django.contrib.auth.models import User; u=User.objects.create_user(username=${json(manager)},email=${json(manager)},password=${json(password)},is_staff=True); p=u.userprofile; p.role='manager'; p.save(update_fields=['role'])`);
  browser = await chromium.launch({ headless: true, executablePath: process.env.QA_BROWSER_PATH || undefined });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('dialog', dialog => dialog.accept());
  await page.goto('http://localhost:5173/');
  await page.getByPlaceholder('you@example.com').fill(manager);
  await page.locator('input[type=password]').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL('**/events-table');
  await page.goto('http://localhost:5173/situation');
  await page.getByText('יצירת חשבון').click();
  await page.getByLabel('שם', { exact: true }).fill(name);
  await page.getByLabel('דוא״ל').fill(volunteer);
  await page.getByLabel('סיסמה ראשונית').fill(password);
  await page.getByRole('button', { name: 'צור חשבון' }).click();
  const row = page.getByRole('row').filter({ hasText: name });
  await row.waitFor();
  assert.equal(await page.getByLabel('סיסמה ראשונית').inputValue(), '');
  let login = await api('token/', { username: volunteer, password });
  assert.equal(login.status, 200, 'new volunteer must be able to sign in on mobile');
  const { access } = await login.json();
  assert.equal((await api('auth/whoami/', null, access)).status, 200);
  assert.equal((await api('auth/session/login/', { username: volunteer, password })).status, 400, 'volunteer cannot sign in as dispatcher');

  await row.getByRole('button', { name: 'השבתת חשבון' }).click();
  await row.getByText('חשבון מושבת').waitFor();
  assert.notEqual((await api('token/', { username: volunteer, password })).status, 200, 'disabled user cannot sign in');
  assert.equal((await api('auth/whoami/', null, access)).status, 401, 'disabled user access token is revoked');
  await row.getByRole('button', { name: 'הפעלת חשבון' }).click();
  await row.getByText('חשבון פעיל').waitFor();
  assert.equal((await api('auth/whoami/', null, access)).status, 401, 'reactivation must not restore old token');
  login = await api('token/', { username: volunteer, password });
  assert.equal(login.status, 200, 'reactivated volunteer may sign in again');

  await row.getByLabel(`תפקיד של ${name}`).selectOption('emergency_dispatcher');
  const roleResponse = page.waitForResponse(response => response.request().method() === 'PATCH' && /\/api\/user\/\d+\/$/.test(new URL(response.url()).pathname));
  await row.getByRole('button', { name: 'שמירת תפקיד' }).click();
  assert.equal((await roleResponse).status(), 200);
  assert.equal((await api('auth/session/login/', { username: volunteer, password })).status, 200, 'promoted user may sign in as dispatcher');
  console.log('PASS: manager created volunteer; mobile login, deactivation/revocation, reactivation, and dispatcher promotion verified.');
} finally {
  if (browser) await browser.close();
  docker(`from django.contrib.auth.models import User; User.objects.filter(username__in=[${json(manager)},${json(volunteer)}]).delete()`);
}
