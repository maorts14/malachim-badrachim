// Local-only fault injection: deliver a dispatch and drop its first response.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const suffix = randomBytes(8).toString('hex');
const manager = `qa-dispatch-${suffix}@example.test`;
const volunteer = `qa-volunteer-${suffix}@example.test`;
const password = `QA-${randomBytes(18).toString('hex')}`;
const title = `QA dispatch retry ${suffix}`;
const root = new URL('../..', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');
const literal = JSON.stringify;
const docker = code => execFileSync('docker', ['compose', '-f', 'docker-compose.local.yml', 'exec', '-T', 'backend', 'python', 'manage.py', 'shell', '-c', code], { cwd: root, stdio: 'pipe' }).toString();
const origin = 'http://localhost:4173';
let browser;
try {
  docker(`from django.contrib.auth.models import User; from django.contrib.gis.geos import Point; from alerts.models import Alert; u=User.objects.create_user(username=${literal(manager)},email=${literal(manager)},password=${literal(password)},is_staff=True); p=u.userprofile; p.role='manager'; p.save(update_fields=['role']); User.objects.create_user(username=${literal(volunteer)},email=${literal(volunteer)}); Alert.objects.create(title=${literal(title)},location=Point(34,32))`);
  browser = await chromium.launch({ headless: true, executablePath: process.env.QA_BROWSER_PATH || undefined });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.goto(`${origin}/`);
  await page.getByPlaceholder('you@example.com').fill(manager);
  await page.locator('input[type=password]').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL('**/events-table');
  let savedKey, dropped = false, retries = 0;
  await page.route('**/api/alerts/*/dispatch/', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const key = route.request().headers()['idempotency-key'];
    assert.ok(key);
    if (!dropped) {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      savedKey = key;
      docker(`from django.contrib.auth.models import User; from alerts.models import Alert; from rest_framework.test import APIClient; a=Alert.objects.get(title=${literal(title)}); u=User.objects.get(username=${literal(volunteer)}); c=APIClient(HTTP_HOST='localhost'); c.force_authenticate(u); r=c.post('/api/alerts/%s/respond/'%a.pk,{'response':'decline'},format='json'); assert r.status_code==200`);
      dropped = true;
      return route.abort('failed');
    }
    retries++;
    assert.equal(key, savedKey);
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    assert.equal((await response.json()).idempotent_replay, true);
    return route.fulfill({ response });
  });
  const row = page.getByRole('row').filter({ hasText: title });
  await row.getByRole('button', { name: 'שבץ' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('label.responder-option').filter({ hasText: volunteer }).locator('input').check();
  await dialog.getByRole('button', { name: 'שיבוץ נבחרים' }).click();
  await dialog.getByRole('alert').filter({ hasText: 'לא ניתן לאשר' }).waitFor();
  await dialog.getByRole('button', { name: 'שיבוץ נבחרים' }).click();
  await page.getByText('הבקשה הקודמת לשיבוץ כבר טופלה.', { exact: false }).waitFor();
  assert.equal(retries, 1);
  assert.match(docker(`from django.contrib.auth.models import User; from alerts.models import Alert, AlertAssignment; a=Alert.objects.get(title=${literal(title)}); u=User.objects.get(username=${literal(volunteer)}); print('STATUS',AlertAssignment.objects.get(alert=a,user=u).status)`), /STATUS DECLINED/);
  console.log('Dropped dispatch response, declined, retried: assignment remains DECLINED.');
} finally {
  if (browser) await browser.close();
  docker(`from alerts.models import Alert; from django.contrib.auth.models import User; Alert.objects.filter(title=${literal(title)}).delete(); User.objects.filter(username__in=[${literal(manager)},${literal(volunteer)}]).delete()`);
}
