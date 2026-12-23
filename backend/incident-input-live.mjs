// Local-only incident API probe. Uses isolated QA records and removes them afterward.
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const suffix = randomBytes(8).toString('hex');
const volunteer = `qa-incident-input-volunteer-${suffix}`;
const manager = `qa-incident-input-manager-${suffix}`;
const q = JSON.stringify;
const docker = (code) => execFileSync('docker', ['compose', '-f', 'docker-compose.local.yml', 'exec', '-T', 'backend', 'python', 'manage.py', 'shell', '-c', code], { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
let alertId;
try {
  const output = docker(`import json; from django.contrib.auth.models import User; from django.contrib.gis.geos import Point; from alerts.models import Alert, AlertAssignment; from alerts.mobile_sessions import issue_mobile_refresh; m=User.objects.create_user(username=${q(manager)}); m.userprofile.role='manager'; m.userprofile.save(update_fields=['role']); v=User.objects.create_user(username=${q(volunteer)}); a=Alert.objects.create(title=${q(`QA incident input ${suffix}`)},location=Point(34,32,srid=4326)); AlertAssignment.objects.create(alert=a,user=v,dispatched_by=m); print(json.dumps({'id':a.pk,'manager':str(issue_mobile_refresh(m).access_token),'volunteer':str(issue_mobile_refresh(v).access_token)}))`);
  const data = JSON.parse(output.trim().split(/\r?\n/).at(-1));
  alertId = data.id;
  for (const [method, path, token, body] of [
    ['POST', `alerts/${alertId}/dispatch/`, data.manager, '[]'],
    ['POST', `alerts/${alertId}/dispatch/`, data.manager, '{"user_ids":{}}'],
    ['POST', `alerts/${alertId}/respond/`, data.volunteer, '[]'],
    ['POST', `alerts/${alertId}/respond/`, data.volunteer, '{"response":[]}'],
    ['POST', `alerts/${alertId}/respond/`, data.volunteer, '{"response":{}}'],
    ['POST', 'alerts/', data.manager, JSON.stringify({ title: `QA invalid ${suffix}`, latitude: true, longitude: 34 })],
    ['PATCH', `alerts/${alertId}/`, data.manager, '{"latitude":32,"longitude":false}'],
    ['POST', 'user/location/', data.volunteer, '[]'],
    ['POST', 'user/location/', data.volunteer, '{"latitude":true,"longitude":false}'],
  ]) {
    const result = spawnSync('postman.exe', [
      'request', method, `http://localhost:8004/api/${path}`,
      '--auth-bearer-token', token, '-H', 'Content-Type:application/json', '-d', body,
      '--script-post-request', "pm.test('reject invalid incident input', function () { pm.response.to.have.status(400); });",
    ], { encoding: 'utf8', stdio: 'pipe' });
    // The CLI returns exit 1 for an expected HTTP 400 even when the assertion passes.
    if (![0, 1].includes(result.status) || !result.stdout.includes('400 Bad Request') || !result.stdout.includes('1 passed') || !result.stdout.includes('reject invalid incident input')) {
      throw new Error(`Unexpected response or failed assertion for ${path}; Postman exit ${result.status}`);
    }
    console.log(`PASS: ${method} ${path} rejects ${body}`);
  }
} finally {
  docker(`from django.contrib.auth.models import User; from alerts.models import Alert; Alert.objects.filter(title__in=[${q(`QA incident input ${suffix}`)},${q(`QA invalid ${suffix}`)}]).delete(); User.objects.filter(username__in=[${q(volunteer)},${q(manager)}]).delete()`);
}
