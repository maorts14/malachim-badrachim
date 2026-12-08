// Local-only verification of logout across refreshed tokens and an open socket.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const { QA_MANAGER, QA_MANAGER_PASSWORD, QA_VOLUNTEER, QA_VOLUNTEER_PASSWORD } = process.env;
if (!QA_MANAGER || !QA_MANAGER_PASSWORD || !QA_VOLUNTEER || !QA_VOLUNTEER_PASSWORD) throw new Error('Local QA credentials required.');
const base = 'http://localhost:8004';
async function request(path, { token, body, method = 'GET' } = {}) {
  return fetch(base + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
}
async function login(username, password) {
  const response = await request('/api/token/', { method: 'POST', body: { username, password } });
  assert.equal(response.status, 200);
  return response.json();
}

let manager, groupId, socket;
try {
  manager = await login(QA_MANAGER, QA_MANAGER_PASSWORD);
  const first = await login(QA_VOLUNTEER, QA_VOLUNTEER_PASSWORD);
  const independent = await login(QA_VOLUNTEER, QA_VOLUNTEER_PASSWORD);
  const refreshedResponse = await request('/api/token/refresh/', { method: 'POST', body: { refresh: first.refresh } });
  assert.equal(refreshedResponse.status, 200);
  const refreshed = await refreshedResponse.json();
  const who = await request('/api/auth/whoami/', { token: refreshed.access });
  assert.equal(who.status, 200);
  const userId = (await who.json()).user.id;
  const create = await request('/api/group/', { token: manager.access, method: 'POST', body: { name: `QA logout ${randomUUID()}`, members: [userId] } });
  assert.equal(create.status, 201);
  groupId = (await create.json()).id;
  socket = new WebSocket(`ws://localhost:8004/ws/messages/?token=${encodeURIComponent(refreshed.access)}`);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  const incoming = new Promise((resolve) => socket.addEventListener('message', resolve, { once: true }));
  const initial = await request('/api/message/', { token: manager.access, method: 'POST', body: { group: groupId, title: 'QA session before logout', text: 'Visible' } });
  assert.equal(initial.status, 201);
  const received = await Promise.race([incoming, delay(5000).then(() => { throw new Error('Initial message did not arrive'); })]);
  assert.equal(JSON.parse(received.data).message.group, groupId);
  const logout = await request('/api/auth/logout/', { token: refreshed.access, method: 'POST', body: { refresh: refreshed.refresh } });
  assert.equal(logout.status, 205);
  const closedPromise = new Promise((resolve) => socket.addEventListener('close', resolve, { once: true }));
  const after = await request('/api/message/', { token: manager.access, method: 'POST', body: { group: groupId, title: 'QA session after logout', text: 'Restricted' } });
  assert.equal(after.status, 201);
  const closed = await Promise.race([closedPromise, delay(5000).then(() => { throw new Error('Logged-out message socket did not close'); })]);
  assert.equal(closed.code, 4401);
  for (const token of [first.access, refreshed.access]) {
    assert.equal((await request('/api/auth/whoami/', { token })).status, 401);
  }
  assert.equal((await request('/api/token/refresh/', { method: 'POST', body: { refresh: refreshed.refresh } })).status, 401);
  assert.equal((await request('/api/auth/whoami/', { token: independent.access })).status, 200);
  console.log('Logout revoked old and current access tokens and the refresh token, closed the socket, and preserved a separate login.');
} finally {
  socket?.close();
  if (groupId && manager) await request(`/api/group/${groupId}/`, { token: manager.access, method: 'DELETE' });
}
