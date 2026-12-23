// Local-only integration: temporarily deactivate a dedicated QA volunteer.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Room, RoomEvent, dispose } from '@livekit/rtc-node';

const { QA_MANAGER, QA_MANAGER_PASSWORD, QA_VOLUNTEER, QA_VOLUNTEER_PASSWORD } = process.env;
if (!QA_MANAGER || !QA_MANAGER_PASSWORD || !QA_VOLUNTEER || !QA_VOLUNTEER_PASSWORD || !/^[a-zA-Z0-9_.@+-]+$/.test(QA_VOLUNTEER)) throw new Error('Local QA credentials required.');
const base = 'http://localhost:8004';
async function request(path, { token, method = 'GET', body } = {}) {
  return fetch(base + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
}
async function login(username, password) {
  const response = await request('/api/token/', { method: 'POST', body: { username, password } });
  assert.equal(response.status, 200);
  return (await response.json()).access;
}
function django(code) {
  return execFileSync('docker', ['compose', '-f', '../docker-compose.local.yml', 'exec', '-T', 'backend', 'python', 'manage.py', 'shell', '-c', code], { encoding: 'utf8' });
}

const first = new Room(), retry = new Room();
let managerToken, groupId, restore = false, socket;
try {
  managerToken = await login(QA_MANAGER, QA_MANAGER_PASSWORD);
  const volunteerToken = await login(QA_VOLUNTEER, QA_VOLUNTEER_PASSWORD);
  const who = await request('/api/auth/whoami/', { token: volunteerToken });
  assert.equal(who.status, 200);
  const userId = (await who.json()).user.id;
  const create = await request('/api/group/', { token: managerToken, method: 'POST', body: { name: `QA deactivate ${randomUUID()}`, members: [userId] } });
  assert.equal(create.status, 201);
  groupId = (await create.json()).id;
  const tokenResponse = await request(`/api/group/${groupId}/ptt-token/`, { token: volunteerToken, method: 'POST' });
  assert.equal(tokenResponse.status, 200);
  const credentials = await tokenResponse.json();
  socket = new WebSocket(`ws://localhost:8004/ws/messages/?token=${encodeURIComponent(volunteerToken)}`);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const initialMessage = new Promise((resolve) => socket.addEventListener('message', resolve, { once: true }));
  const initialResponse = await request('/api/message/', { token: managerToken, method: 'POST', body: { group: groupId, title: 'QA before deactivation', text: 'Connected' } });
  assert.equal(initialResponse.status, 201);
  const initialEvent = await Promise.race([initialMessage, delay(5000).then(() => { throw new Error('Initial group message not received'); })]);
  assert.equal(JSON.parse(initialEvent.data).message.group, groupId);
  let disconnected = false;
  first.on(RoomEvent.Disconnected, () => { disconnected = true; });
  await first.connect('ws://127.0.0.1:7880', credentials.token);
  restore = true;
  const output = django(`
from django.contrib.auth.models import User
from django.test import Client
from uuid import uuid4
target = User.objects.get(username='${QA_VOLUNTEER}')
assert target.is_active and not target.is_staff and not target.is_superuser
assert not target.groups.exists() and not target.user_permissions.exists()
admin = User.objects.create_superuser(username='qa_temp_admin_' + uuid4().hex, email='', password=None)
try:
    client = Client(HTTP_HOST='localhost')
    client.force_login(admin)
    data = {'username': target.username, 'first_name': target.first_name, 'last_name': target.last_name, 'email': target.email, 'date_joined_0': target.date_joined.strftime('%Y-%m-%d'), 'date_joined_1': target.date_joined.strftime('%H:%M:%S'), '_save': 'Save'}
    response = client.post(f'/admin/auth/user/{target.pk}/change/', data)
    target.refresh_from_db()
    assert response.status_code == 302 and not target.is_active
    print('QA admin deactivated account')
finally:
    admin.delete()
`);
  assert.match(output, /QA admin deactivated account/);
  const socketClosed = new Promise((resolve) => socket.addEventListener('close', resolve, { once: true }));
  const afterResponse = await request('/api/message/', { token: managerToken, method: 'POST', body: { group: groupId, title: 'QA after deactivation', text: 'Restricted' } });
  assert.equal(afterResponse.status, 201);
  const closed = await Promise.race([socketClosed, delay(5000).then(() => { throw new Error('Deactivated message socket remained open'); })]);
  assert.equal(closed.code, 4401);
  await delay(1000);
  assert.equal(disconnected, true);
  assert.notEqual((await request(`/api/group/${groupId}/ptt-token/`, { token: volunteerToken, method: 'POST' })).status, 200);
  let rejoined = false;
  try { await retry.connect('ws://127.0.0.1:7880', credentials.token); rejoined = true; } catch { /* Expected rejection. */ }
  assert.equal(rejoined, false, 'Cached token recreated the retired room');
  console.log('Admin deactivation disconnected voice and message clients and denied fresh and cached room access.');
} finally {
  socket?.close();
  await Promise.allSettled([first.disconnect(), retry.disconnect()]);
  if (restore) django(`from django.contrib.auth.models import User; User.objects.filter(username='${QA_VOLUNTEER}').update(is_active=True)`);
  if (groupId && managerToken) await request(`/api/group/${groupId}/`, { token: managerToken, method: 'DELETE' });
  await dispose();
}
