// Local-only check of member removal without interrupting remaining participants.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Room, RoomEvent, dispose } from '@livekit/rtc-node';

const { QA_MANAGER, QA_MANAGER_PASSWORD, QA_VOLUNTEER, QA_VOLUNTEER_PASSWORD } = process.env;
if (!QA_MANAGER || !QA_MANAGER_PASSWORD || !QA_VOLUNTEER || !QA_VOLUNTEER_PASSWORD) throw new Error('Local QA credentials required.');
const base = 'http://localhost:8004';
async function request(path, { token, method = 'GET', body } = {}) {
  const response = await fetch(base + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return response;
}
async function login(username, password) {
  const response = await request('/api/token/', { method: 'POST', body: { username, password } });
  assert.equal(response.status, 200, 'Local login failed');
  return (await response.json()).access;
}

let groupId;
let managerToken;
const first = new Room();
const second = new Room();
const remaining = new Room();
const afterReadd = new Room();
try {
  managerToken = await login(QA_MANAGER, QA_MANAGER_PASSWORD);
  const volunteerToken = await login(QA_VOLUNTEER, QA_VOLUNTEER_PASSWORD);
  const who = await request('/api/auth/whoami/', { token: volunteerToken });
  assert.equal(who.status, 200);
  const userId = (await who.json()).user.id;
  const create = await request('/api/group/', { token: managerToken, method: 'POST', body: { name: `QA revocation ${randomUUID()}`, members: [userId] } });
  assert.equal(create.status, 201);
  groupId = (await create.json()).id;
  const tokenResponse = await request(`/api/group/${groupId}/ptt-token/`, { token: volunteerToken, method: 'POST' });
  assert.equal(tokenResponse.status, 200);
  const credentials = await tokenResponse.json();
  let disconnected = false;
  first.on(RoomEvent.Disconnected, () => { disconnected = true; });
  await first.connect('ws://127.0.0.1:7880', credentials.token);
  const remainingTokenResponse = await request(`/api/group/${groupId}/ptt-token/`, { token: managerToken, method: 'POST' });
  assert.equal(remainingTokenResponse.status, 200);
  const remainingCredentials = await remainingTokenResponse.json();
  assert.equal(remainingCredentials.room, credentials.room);
  let remainingDisconnected = false;
  remaining.on(RoomEvent.Disconnected, () => { remainingDisconnected = true; });
  await remaining.connect('ws://127.0.0.1:7880', remainingCredentials.token);
  const removal = await request(`/api/group/${groupId}/`, { token: managerToken, method: 'PATCH', body: { members: [] } });
  assert.equal(removal.status, 200);
  const newToken = await request(`/api/group/${groupId}/ptt-token/`, { token: volunteerToken, method: 'POST' });
  assert.equal(newToken.status, 404, 'Removed volunteer unexpectedly obtained a new token');
  await delay(2000);
  assert.equal(disconnected, true, 'Removed member was not disconnected');
  assert.equal(remainingDisconnected, false, 'Remaining member was disconnected');
  const remainingAfter = await request(`/api/group/${groupId}/ptt-token/`, { token: managerToken, method: 'POST' });
  assert.equal((await remainingAfter.json()).room, credentials.room);
  let rejoined = false;
  try {
    await second.connect('ws://127.0.0.1:7880', credentials.token);
    rejoined = true;
  } catch {
    // Rejoining with cached credentials is permitted on self-hosted LiveKit.
  }
  assert.equal(rejoined, true, 'Expected cached credentials to rejoin the existing room');
  await delay(2000);
  assert.equal(remaining.remoteParticipants.size, 1, 'Rejoining member was not visible to remaining participant');
  await second.disconnect();
  const readd = await request(`/api/group/${groupId}/`, { token: managerToken, method: 'PATCH', body: { members: [userId] } });
  assert.equal(readd.status, 200);
  const restoredResponse = await request(`/api/group/${groupId}/ptt-token/`, { token: volunteerToken, method: 'POST' });
  assert.equal(restoredResponse.status, 200);
  const restoredCredentials = await restoredResponse.json();
  assert.equal(restoredCredentials.room, credentials.room);
  await afterReadd.connect('ws://127.0.0.1:7880', restoredCredentials.token);
  assert.equal(remainingDisconnected, false);
  console.log('Removed participant disconnected; remaining participant stayed connected; cached token rejoined; re-added member obtained new credentials and rejoined.');
} finally {
  await Promise.allSettled([first.disconnect(), second.disconnect(), remaining.disconnect(), afterReadd.disconnect()]);
  if (groupId && managerToken) await request(`/api/group/${groupId}/`, { token: managerToken, method: 'DELETE' });
  await dispose();
}
