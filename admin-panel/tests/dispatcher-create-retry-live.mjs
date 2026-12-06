// Local-only fault injection: save an incident, then drop its first response.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const suffix = randomBytes(8).toString('hex');
const username = `qa-create-${suffix}@example.test`;
const password = `QA-${randomBytes(18).toString('hex')}`;
const title = `QA creation retry ${suffix}`;
const root = new URL('../..', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');
const literal = JSON.stringify;
const docker = code => execFileSync('docker', ['compose', '-f', 'docker-compose.local.yml', 'exec', '-T', 'backend', 'python', 'manage.py', 'shell', '-c', code], { cwd: root, stdio: 'pipe' }).toString();
const origin = 'http://localhost:4173';
let browser;
try {
  docker(`from django.contrib.auth.models import User; u=User.objects.create_user(username=${literal(username)},email=${literal(username)},password=${literal(password)},is_staff=True); p=u.userprofile; p.role='manager'; p.save(update_fields=['role'])`);
  browser = await chromium.launch({ headless: true, executablePath: process.env.QA_BROWSER_PATH || undefined });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.goto(`${origin}/`);
  await page.getByPlaceholder('you@example.com').fill(username);
  await page.locator('input[type=password]').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL('**/events-table');
  let savedId, savedKey, retries = 0;
  await page.route('**/api/alerts/', async route => {
    const request = route.request();
    if (request.method() !== 'POST' || request.postDataJSON().title !== title) return route.continue();
    if (!savedId) {
      savedKey = request.headers()['idempotency-key'];
      assert.ok(savedKey);
      const response = await route.fetch();
      assert.equal(response.status(), 201);
      savedId = (await response.json()).id;
      return route.abort('failed');
    }
    retries++;
    assert.equal(request.headers()['idempotency-key'], savedKey);
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    assert.equal((await response.json()).id, savedId);
    return route.fulfill({ response });
  });
  await page.getByRole('button', { name: /אירוע חדש/ }).first().click();
  await page.getByLabel('כותרת האירוע').fill(title);
  await page.getByLabel('קו רוחב').fill('32.0853');
  await page.getByLabel('קו אורך').fill('34.7818');
  await page.getByRole('button', { name: 'צור אירוע', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'לא ניתן לאשר' }).waitFor();
  await page.getByRole('button', { name: 'צור אירוע', exact: true }).click();
  await page.waitForURL('**/events-table');
  await page.getByRole('row').filter({ hasText: title }).waitFor();
  assert.equal(retries, 1);
  assert.match(docker(`from alerts.models import Alert; print('COUNT',Alert.objects.filter(title=${literal(title)}).count())`), /COUNT 1/);
  console.log('Dropped committed response; retry returned the original incident and exactly one row exists.');
} finally {
  if (browser) await browser.close();
  docker(`from alerts.models import Alert; from django.contrib.auth.models import User; Alert.objects.filter(title=${literal(title)}).delete(); User.objects.filter(username=${literal(username)}).delete()`);
}
