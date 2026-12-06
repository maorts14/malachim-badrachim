// Local-only test: the designated QA volunteer is temporarily made a dispatcher.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Room, RoomEvent, dispose } from '@livekit/rtc-node';

const { QA_MANAGER, QA_MANAGER_PASSWORD, QA_VOLUNTEER, QA_VOLUNTEER_PASSWORD } = process.env;
if (!QA_MANAGER || !QA_MANAGER_PASSWORD || !QA_VOLUNTEER || !QA_VOLUNTEER_PASSWORD) throw new Error('Local QA credentials required.');
const base = 'http://localhost:8004';
async function request(path, { token, method = 'GET', body } = {}) {
  return fetch(base + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
}
async function login(username, password) {
  const response = await request('/api/token/', { method: 'POST', body: { username, password } });
  assert.equal(response.status, 200);
  return (await response.json()).access;
}

const first = new Room();
const retry = new Room();
let managerToken, groupId, profileId, roleChanged = false;
try {
  managerToken = await login(QA_MANAGER, QA_MANAGER_PASSWORD);
  const volunteerToken = await login(QA_VOLUNTEER, QA_VOLUNTEER_PASSWORD);
  const profilesResponse = await request('/api/user/', { token: managerToken });
  assert.equal(profilesResponse.status, 200);
  const profiles = await profilesResponse.json();
  const profile = profiles.find((item) => item.username === QA_VOLUNTEER);
  assert.equal(profile?.role, 'user', 'QA account must start as a volunteer');
  profileId = profile.id;
  const create = await request('/api/group/', { token: managerToken, method: 'POST', body: { name: `QA role ${randomUUID()}`, members: [] } });
  assert.equal(create.status, 201);
  groupId = (await create.json()).id;
  const promote = await request(`/api/user/${profileId}/`, { token: managerToken, method: 'PATCH', body: { role: 'emergency_dispatcher' } });
  assert.equal(promote.status, 200);
  roleChanged = true;
  const tokenResponse = await request(`/api/group/${groupId}/ptt-token/`, { token: volunteerToken, method: 'POST' });
  assert.equal(tokenResponse.status, 200);
  const credentials = await tokenResponse.json();
  let disconnected = false;
  first.on(RoomEvent.Disconnected, () => { disconnected = true; });
  await first.connect('ws://127.0.0.1:7880', credentials.token);
  const demote = await request(`/api/user/${profileId}/`, { token: managerToken, method: 'PATCH', body: { role: 'user' } });
  assert.equal(demote.status, 200);
  roleChanged = false;
  await delay(1000);
  assert.equal(disconnected, true);
  assert.equal((await request(`/api/group/${groupId}/ptt-token/`, { token: volunteerToken, method: 'POST' })).status, 404);
  let rejoined = false;
  try { await retry.connect('ws://127.0.0.1:7880', credentials.token); rejoined = true; } catch { /* Expected rejection. */ }
  assert.equal(rejoined, false, 'Cached token recreated the retired room');
  console.log('Demotion disconnected the dispatcher and denied both fresh and cached room access.');
} finally {
  await Promise.allSettled([first.disconnect(), retry.disconnect()]);
  if (roleChanged) await request(`/api/user/${profileId}/`, { token: managerToken, method: 'PATCH', body: { role: 'user' } });
  if (groupId) await request(`/api/group/${groupId}/`, { token: managerToken, method: 'DELETE' });
  await dispose();
}
