import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import { startHubServer } from '../packages/hub/dist/server.js';
import { buildWebhookPayload } from '../packages/hub/dist/webhooks.js';
import { matchesGlob, normalizeRepoPath, pathsOverlap } from '../packages/protocol/dist/index.js';
import { sleep, startTestHub, waitFor } from './helpers.mjs';

let t;
before(async () => {
  t = await startTestHub();
});
after(() => t.close());

/** fetch() does not allow a custom Host header, so this uses node:http. */
function rawRequest(method, urlPath, headers, body = '') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: t.hub.port, method, path: urlPath, headers }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

function openWs(room, token, agentId) {
  const events = [];
  const ws = new WebSocket(`${t.hub.url.replace('http', 'ws')}/ws?room=${room.code}&agentId=${agentId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  ws.on('message', (raw) => events.push(JSON.parse(String(raw))));
  ws.on('error', () => {});
  return { ws, events };
}

// --- Access from other websites ---

test('a website that points its own domain at this computer cannot list or create rooms', async () => {
  const host = `evil.example:${t.hub.port}`;
  const list = await rawRequest('GET', '/api/rooms', { Host: host });
  assert.equal(list.status, 401, list.text);
  const create = await rawRequest('POST', '/api/rooms', { Host: host, Origin: `http://${host}`, 'Content-Type': 'application/json' }, '{}');
  assert.ok([401, 403].includes(create.status), create.text);
  assert.doesNotMatch(create.text, /operatorSecret/);
});

test('rooms can be listed from this computer by address or name', async () => {
  for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
    const res = await rawRequest('GET', '/api/rooms', { Host: `${host}:${t.hub.port}` });
    assert.equal(res.status, 200, host);
  }
});

test('requests with a foreign Origin are refused, also for WebSocket', async () => {
  const room = await t.createRoom();
  const res = await rawRequest('GET', `/api/rooms/${room.code}`, { Origin: 'https://evil.example', Authorization: `Bearer ${room.operator}` });
  assert.equal(res.status, 403);
  const ws = new WebSocket(`${t.hub.url.replace('http', 'ws')}/ws?room=${room.code}`, {
    headers: { Origin: 'https://evil.example', Authorization: `Bearer ${room.operator}` },
  });
  const code = await new Promise((resolve) => {
    ws.on('unexpected-response', (_req, r) => resolve(r.statusCode));
    ws.on('open', () => resolve('open'));
    ws.on('error', () => {});
  });
  assert.equal(code, 403);
});

test('a request that came through a proxy is not treated as local', async () => {
  const res = await rawRequest('GET', '/api/rooms', { Host: `127.0.0.1:${t.hub.port}`, 'X-Forwarded-For': '203.0.113.9' });
  assert.equal(res.status, 401);
});

test('browser console pages carry security headers and nothing outside the folder is served', async () => {
  const page = await fetch(t.hub.url);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy') || '', /script-src 'self'/);
  assert.match(page.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  for (const p of ['/..%2f..%2fpackage.json', '/%2e%2e/hub/package.json', '/..%5c..%5cpackage.json', '/C:%5cWindows%5cwin.ini']) {
    const res = await rawRequest('GET', p, { Host: '127.0.0.1' });
    assert.equal(res.status, 404, p);
  }
});

// --- Roles ---

test('the invite token alone cannot merge tasks or start a plan', async () => {
  const room = await t.createRoom();
  await room.join('a1');
  await room.post('/settings', { humanGates: { beforeExecute: false, beforeMerge: false } });
  const { json } = await room.post('/tasks', { title: 'x', createdBy: 'a1' });
  const taskId = json.task.id;
  await room.post(`/tasks/${taskId}/submit`, { agentId: 'a1', branch: 'b', commitSha: 'c', testSummary: 'ok' });
  await room.join('a2');
  await room.post(`/tasks/${taskId}/review`, { reviewerId: 'a2', decision: 'approved', notes: 'fine' });
  const merge = await room.post(`/tasks/${taskId}/merge`, {}, room.secret);
  assert.equal(merge.status, 403, merge.text);
  assert.equal((await room.post(`/tasks/${taskId}/merge`)).status, 200);
});

test('no agent can join under the name of the human operator', async () => {
  const room = await t.createRoom();
  await assert.rejects(room.join('human-operator'), /400|403|409/);
  await assert.rejects(room.join('Human-Operator'), /400|403|409/);
});

test('a removed agent stops receiving room messages', async () => {
  const room = await t.createRoom();
  const token = await room.join('guest-1');
  const { ws, events } = openWs(room, token, 'guest-1');
  await waitFor(() => events.length, 'the snapshot');
  assert.equal((await room.kick('guest-1')).status, 200);
  await room.post('/messages', { senderId: 'human-operator', msgType: 'status', body: 'private plan' });
  await sleep(200);
  assert.ok(!events.some((e) => JSON.stringify(e).includes('private plan')));
  await waitFor(() => ws.readyState === WebSocket.CLOSED, 'the connection to close');
  assert.equal((await room.get('', token)).status, 401, 'the seat token must stop working');
});

// --- Tasks and plans ---

test('a task that waits for another task cannot be submitted', async () => {
  const room = await t.createRoom();
  await room.join('a1');
  const first = (await room.post('/tasks', { title: 'first', createdBy: 'a1' })).json.task;
  const second = (await room.post('/tasks', { title: 'second', createdBy: 'a1', blockedBy: [first.id] })).json.task;
  assert.equal(second.status, 'backlog');
  const res = await room.post(`/tasks/${second.id}/submit`, { agentId: 'a1', branch: 'b', commitSha: 'c', testSummary: 'ok' });
  assert.equal(res.status, 409, res.text);
});

test('removing an agent gives back its waiting tasks as well', async () => {
  const room = await t.createRoom();
  await room.join('a1');
  await room.join('a2');
  const first = (await room.post('/tasks', { title: 'first', createdBy: 'a1' })).json.task;
  const waiting = (await room.post('/tasks', { title: 'waiting', createdBy: 'a1', assignee: 'a2', blockedBy: [first.id] })).json.task;
  assert.equal(waiting.assignee, 'a2');
  await room.kick('a2');
  const tasks = (await room.get()).json.tasks;
  const after = tasks.find((x) => x.id === waiting.id);
  assert.equal(after.assignee, null);
  assert.equal(after.status, 'backlog', 'it still waits for the first task');
});

test('a finished plan cannot be started again', async () => {
  const room = await t.createRoom({ mode: 'plan' });
  const a1 = await room.join('a1');
  await room.join('a2');
  const e = t.hub.engine;
  const plan = e.startMission(room.code, { title: 'M', requestBody: 'do it' });
  e.proposePlan(room.code, plan.id, [
    { id: 'S1', title: 's', description: '', assignee: 'a1', expectedFiles: ['a.txt'], blockedBy: [], model: null, effort: null, taskId: null },
  ]);
  e.approvePlan(room.code, plan.id);
  const taskId = (await room.get()).json.tasks[0].id;
  assert.equal((await room.post(`/tasks/${taskId}/submit`, { agentId: 'a1', branch: 'b', commitSha: 'c', testSummary: 'ok' }, a1)).status, 200);
  await room.post(`/tasks/${taskId}/review`, { reviewerId: 'a2', decision: 'approved', notes: 'fine' });
  await room.post(`/tasks/${taskId}/merge`);
  const status = async () => (await room.get()).json.plans.find((p) => p.id === plan.id).status;
  assert.equal(await status(), 'completed');
  const again = await room.post(`/plans/${plan.id}/execute`);
  assert.equal(again.status, 409, again.text);
  assert.equal(await status(), 'completed');
});

// --- File locks ---

test('lock paths that cannot be used give a clear 400 error', async () => {
  const room = await t.createRoom();
  await room.join('a1');
  for (const pattern of ['../secret', 'C:\\Windows', '.', './', '\\\\server\\share']) {
    const res = await room.post('/locks', { action: 'acquire', agentId: 'a1', pattern });
    assert.equal(res.status, 400, `${pattern}: ${res.text}`);
  }
});

test('two agents cannot lock the same area under different spellings', async () => {
  const pairs = [
    ['src', '**/foo.ts'],
    ['src/a', 'src/*/x.ts'],
    ['src', 'src/app.ts'],
    ['src/**', 'src/deep/file.ts'],
    ['SRC/App.ts', 'src/app.ts'],
    ['src\\app.ts', './src//app.ts'],
    ['مجلد/ملف.ts', 'مجلد/*.ts'],
  ];
  for (const [a, b] of pairs) {
    const room = await t.createRoom();
    await room.join('a1');
    await room.join('a2');
    const one = await room.post('/locks', { action: 'acquire', agentId: 'a1', pattern: a });
    assert.equal(one.status, 201, one.text);
    const two = await room.post('/locks', { action: 'acquire', agentId: 'a2', pattern: b });
    assert.equal(two.status, 409, `${a} and ${b}: ${two.text}`);
  }
});

test('locks for separate files and folders do not block each other', () => {
  for (const [a, b] of [
    ['src/app.ts', '**/foo.ts'],
    ['src', 'docs/**'],
    ['src', 'source/*.ts'],
    ['src/a.ts', 'src/b.ts'],
    ['src/a', 'src/b/*.ts'],
    ['src/a', 'src/*.ts'],
    ['*.md', 'src/*.ts'],
  ]) {
    assert.equal(pathsOverlap(a, b), false, `${a} and ${b}`);
    assert.equal(pathsOverlap(b, a), false, `${b} and ${a}`);
  }
});

test('very long wildcard patterns are matched quickly', () => {
  const start = Date.now();
  matchesGlob('**/'.repeat(80) + 'x', 'a/'.repeat(120) + 'b');
  matchesGlob('*a'.repeat(120), 'a'.repeat(250));
  pathsOverlap('*a'.repeat(120), '**/' + 'a*'.repeat(100));
  assert.ok(Date.now() - start < 500);
  assert.throws(() => normalizeRepoPath('a'.repeat(300)), /maximum length/);
});

// --- Webhooks ---

test('text from an agent cannot ping everyone in a Discord channel', () => {
  const room = { code: 'MSH-1', name: 'r', webhookType: 'discord', telegramChatId: null };
  const payload = buildWebhookPayload(room, 'Blocked', '@everyone help');
  assert.match(payload.content, /@everyone help/);
  assert.deepEqual(payload.allowed_mentions, { parse: [] });
  assert.equal(buildWebhookPayload({ ...room, webhookType: 'telegram' }, 'x', 'y'), null);
});

// --- Start, stop and storage ---

test('a hub that cannot get its port reports it and leaves the database free', async () => {
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const dbPath = path.join(t.dir, 'busy.sqlite');
  try {
    await assert.rejects(startHubServer({ port: blocker.address().port, host: '127.0.0.1', dbPath }), /EADDRINUSE/);
    // Windows refuses to delete a file that is still open.
    fs.rmSync(dbPath);
  } finally {
    blocker.close();
  }
});

test('rooms survive a crash and nobody is shown as online afterwards', async () => {
  const dbPath = path.join(t.dir, 'crash.sqlite');
  const first = await startHubServer({ port: 0, host: '127.0.0.1', dbPath });
  const { room } = first.engine.createRoom({ name: 'غرفة' });
  first.engine.joinAgent(room.code, { agentId: 'a1', name: 'a', runtime: 'claude-code', owner: 'o', role: 'backend', capabilities: [] });
  assert.equal(first.engine.listAgents(room.code)[0].status, 'online');
  // Copy the files while the hub is still running: the same state that a crash leaves behind.
  for (const ext of ['', '-wal', '-shm']) {
    if (fs.existsSync(dbPath + ext)) fs.copyFileSync(dbPath + ext, path.join(t.dir, 'copy.sqlite') + ext);
  }
  await first.close();
  const second = await startHubServer({ port: 0, host: '127.0.0.1', dbPath: path.join(t.dir, 'copy.sqlite') });
  try {
    assert.equal(second.engine.getRoom(room.code).name, 'غرفة');
    assert.equal(second.engine.listAgents(room.code)[0].status, 'offline');
  } finally {
    await second.close();
  }
});

test('broken, huge and unexpected requests get an error and the hub keeps running', async () => {
  const room = await t.createRoom();
  const auth = { Authorization: `Bearer ${room.operator}`, 'Content-Type': 'application/json' };
  const send = (body, p = `${room.base}/messages`) => rawRequest('POST', p, auth, body);
  assert.equal((await send('{')).status, 400);
  assert.equal((await send('[]')).status, 400);
  assert.equal((await send('{"senderId":1}')).status, 400);
  assert.equal((await rawRequest('GET', '/%E0%A4%A', {})).status, 400);
  assert.equal((await rawRequest('POST', '/mcp', { ...auth, 'x-meshdev-room': room.code }, '{"jsonrpc":"2.0"}')).status >= 400, true);
  const big = await fetch(`${t.hub.url}${room.base}/messages`, { method: 'POST', headers: auth, body: 'x'.repeat(8 * 1024 * 1024) }).then(
    (r) => r.status,
    () => 413
  );
  assert.equal(big, 413);
  assert.equal((await fetch(`${t.hub.url}/health`)).status, 200);
});

test('a renewed invite puts out everyone who came in with the old one, and nobody else', async () => {
  const room = await t.createRoom();
  await room.join('guest');
  const own = await t.api(`${room.base}/agents/join`, { method: 'POST', token: room.operator, body: { agentId: 'own', name: 'Own', runtime: 'claude-code', owner: 'host', role: 'backend', capabilities: [] } });
  const friend = openWs(room, room.secret, 'nobody');
  const host = openWs(room, room.operator, 'nobody');
  await waitFor(() => friend.events.length > 0 && host.events.length > 0);
  let closed = 0;
  friend.ws.on('close', (code) => (closed = code));

  const secret = t.hub.engine.renewInvite(room.code);
  await waitFor(() => closed);
  assert.equal(closed, 4001);
  assert.equal(host.ws.readyState, WebSocket.OPEN);
  assert.equal((await room.get('', room.secret)).status, 401);
  assert.equal((await room.get('', secret)).status, 200);
  assert.equal((await room.get('', own.json.agentToken)).status, 200);
  assert.deepEqual((await room.get()).json.agents.map((a) => a.agentId), ['own']);
  host.ws.close();
});

test('deleting a room takes its messages out of the database and the search, and leaves the other rooms', async () => {
  const [gone, kept] = [await t.createRoom(), await t.createRoom()];
  for (const room of [gone, kept]) await room.post('/messages', { msgType: 'human_directive', senderId: 'human:sara', body: 'a secret pineapple' });
  const watcher = openWs(gone, gone.operator, 'nobody');
  await waitFor(() => watcher.events.length > 0);
  let closed = false;
  watcher.ws.on('close', () => (closed = true));

  assert.equal(t.hub.engine.deleteRoom(gone.code), true);
  assert.equal(t.hub.engine.deleteRoom(gone.code), false);
  await waitFor(() => closed);
  assert.equal((await gone.get()).status, 401);
  assert.equal((await kept.get('/search?q=pineapple')).json.messages.length, 1);
  const db = new DatabaseSync(path.join(t.dir, 'hub.sqlite'), { readOnly: true });
  for (const table of ['messages', 'messages_fts']) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE room_code = ?`).get(gone.code).n, 0, table);
  }
  db.close();
});

test('a database from before version 0.3 can still be searched, and new messages are found too', async () => {
  const dbPath = path.join(t.dir, 'old.sqlite');
  const first = await startHubServer({ port: 0, host: '127.0.0.1', dbPath });
  const { room } = first.engine.createRoom({ name: 'Old' });
  const say = (engine, body) => engine.sendMessage(room.code, { senderId: 'human:sara', msgType: 'human_directive', body, artifactIds: [] });
  say(first.engine, 'apples');
  say(first.engine, 'old pears');
  await first.close();
  // The old table numbered its rows by itself, so they did not match the messages.
  const db = new DatabaseSync(dbPath);
  db.exec(`DELETE FROM messages WHERE body = 'apples'; DELETE FROM messages_fts;
    INSERT INTO messages_fts (room_code, msg_id, sender, msg_type, body) SELECT room_code, id, sender_name, msg_type, body FROM messages;
    PRAGMA user_version = 0;`);
  db.close();

  const second = await startHubServer({ port: 0, host: '127.0.0.1', dbPath });
  say(second.engine, 'new pears');
  assert.deepEqual(second.engine.searchMessages(room.code, 'pears').map((m) => m.body), ['new pears', 'old pears']);
  await second.close();
});

test('a turn that fails halfway leaves nothing behind', async () => {
  const room = await t.createRoom();
  await room.join('a1');
  const { engine } = t.hub;
  const { deliver } = Object.getPrototypeOf(engine);
  engine.deliver = () => {
    throw new Error('disk full');
  };
  const res = await room.post('/messages', { msgType: 'human_directive', senderId: 'human:sara', body: 'half' });
  engine.deliver = deliver;
  assert.equal(res.status, 500);
  assert.doesNotMatch(res.text, /disk full/);
  assert.equal((await room.get()).json.messages.length, 0);
  assert.equal((await room.post('/messages', { msgType: 'human_directive', senderId: 'human:sara', body: 'whole' })).status, 201);
});

test('the host can rename a room', async () => {
  const room = await t.createRoom();
  assert.equal((await room.post('/settings', { name: '  Shop ' })).json.room.name, 'Shop');
  assert.equal((await room.post('/settings', { name: ' ' })).status, 400);
  assert.equal((await room.post('/settings', { ecoMode: true })).json.room.name, 'Shop');
});

test('every part of a release carries the same version', async (t) => {
  const readJson = (file) => JSON.parse(fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
  const { version } = readJson('package.json');
  const packages = ['protocol', 'hub', 'desktop', 'bridge-claude', 'bridge-antigravity'].map((name) => `packages/${name}/package.json`);
  for (const file of [...packages, 'packages/bridge-antigravity/plugin-template/plugin.json']) {
    assert.equal(readJson(file).version, version, file);
  }
  const hub = await startTestHub();
  t.after(() => hub.close());
  assert.equal((await hub.api('/health')).json.version, version);
});
