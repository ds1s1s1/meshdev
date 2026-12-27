import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startTestHub, waitFor } from './helpers.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const guard = path.join(repo, 'scripts/git-pre-commit-guard.mjs');
const bridges = ['claude', 'antigravity'];
const dist = (bridge, file) => path.join(repo, `packages/bridge-${bridge}/dist/${file}.js`);

let t;
let project;
before(async () => {
  t = await startTestHub();
  project = path.join(t.dir, 'مشروع جديد');
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
});
after(() => t.close());

const envFor = (room, token, agentId, hubUrl = t.hub.url) => ({
  ...process.env,
  MESHDEV_HUB_URL: hubUrl,
  MESHDEV_ROOM: room.code,
  MESHDEV_TOKEN: token,
  MESHDEV_AGENT_ID: agentId,
  MESHDEV_REPO_ROOT: project,
});

function run(script, env, input = '', cwd = project) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [script], { env, cwd, windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => resolve({ code, stderr, ms: Date.now() - started }));
    child.stdin.end(input);
  });
}
const editOf = (file) => JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: file } });

/** Accepts connections and never answers, like a hub on a computer that went to sleep. */
async function silentServer() {
  const sockets = [];
  const server = net.createServer((s) => sockets.push(s.on('error', () => {})));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    count: () => sockets.length,
    close: () => {
      sockets.forEach((s) => s.destroy());
      server.close();
    },
  };
}

for (const bridge of bridges) {
  test(`${bridge}: the edit hook blocks a file that another agent locked and nothing else`, async () => {
    const room = await t.createRoom();
    const token = await room.join('me');
    await room.join('peer');
    await room.post('/locks', { action: 'acquire', agentId: 'peer', pattern: 'src/ملف.ts' });
    await room.post('/locks', { action: 'acquire', agentId: 'me', pattern: 'src/mine.ts' });
    const hook = dist(bridge, 'hook-lock-check');
    const env = envFor(room, token, 'me');
    const blocked = await run(hook, env, editOf(path.join(project, 'src', 'ملف.ts')));
    assert.equal(blocked.code, 2);
    assert.match(blocked.stderr, /locked by peer "peer"/);
    for (const allowed of ['src/mine.ts', 'src/free.ts', path.join(t.dir, 'outside.ts'), '../up.ts']) {
      assert.equal((await run(hook, env, editOf(allowed))).code, 0, allowed);
    }
    assert.equal((await run(hook, env, 'not json')).code, 0);
  });

  test(`${bridge}: an edit is not held up for long when the hub does not answer`, async () => {
    const silent = await silentServer();
    try {
      const res = await run(dist(bridge, 'hook-lock-check'), envFor({ code: 'MSH-X' }, 'token', 'me', silent.url), editOf('src/a.ts'));
      assert.equal(res.code, 0);
      assert.ok(res.ms < 8000, `took ${res.ms} ms`);
    } finally {
      silent.close();
    }
  });

  test(`${bridge}: tools reach the hub, wait returns a message, and closing the agent ends the bridge`, async () => {
    const room = await t.createRoom();
    const client = new Client({ name: 'test', version: '1' });
    const transport = new StdioClientTransport({ command: process.execPath, args: [dist(bridge, 'index')], env: envFor(room, room.secret, 'me'), stderr: 'ignore' });
    await client.connect(transport);
    const call = async (name, args) => {
      const res = await client.callTool({ name, arguments: args });
      assert.ok(!res.isError, res.content[0].text);
      return JSON.parse(res.content[0].text);
    };
    await call('mesh_join', { role: 'backend' });
    const { task } = await call('mesh_tasks', {
      action: 'create',
      title: 'واجهة',
      expectedFiles: ['src/a.ts'],
      assignedModel: 'opus',
      assignedEffort: 'high',
    });
    assert.deepEqual([task.title, task.expectedFiles, task.assignedModel, task.assignedEffort], ['واجهة', ['src/a.ts'], 'opus', 'high']);

    await waitFor(async () => (await room.get()).json.agents.find((a) => a.agentId === 'me')?.status === 'online', 'the bridge to connect');
    const waiting = call('mesh_wait', { agentId: 'me', timeoutSeconds: 20 });
    await room.post('/messages', { senderId: 'human-operator', msgType: 'human_directive', body: 'ابدأ العمل' });
    assert.match(JSON.stringify(await waiting), /ابدأ العمل/);

    // The agent closes while a second wait is still open.
    client.callTool({ name: 'mesh_wait', arguments: { agentId: 'me', timeoutSeconds: 300 } }).catch(() => {});
    const { pid } = transport;
    const child = transport._process;
    child.stdin.end();
    await waitFor(() => child.exitCode !== null, `bridge ${pid} to exit`, 5000);
    await client.close();
  });
}

for (const bridge of bridges) {
  test(`${bridge}: joining while the bridge is still joining by itself uses the seat it got`, async (ctx) => {
    const keys = [];
    const hub = http.createServer((req, res) => {
      if (!req.url.endsWith('/agents/join')) return res.end('{}');
      keys.push(req.headers.authorization);
      setTimeout(() => res.end('{"agent":{"agentId":"me"},"agentToken":"seat"}'), 300);
    });
    await new Promise((resolve) => hub.listen(0, '127.0.0.1', resolve));
    const env = { ...envFor({ code: 'MSH-AAA-111' }, 'invite', 'me', `http://127.0.0.1:${hub.address().port}`), MESHDEV_AGENT_TOKEN: '' };
    const client = new Client({ name: 'test', version: '1' });
    ctx.after(async () => {
      await client.close();
      hub.close();
      hub.closeAllConnections();
    });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [dist(bridge, 'index')], env, stderr: 'ignore' }));
    await client.callTool({ name: 'mesh_join', arguments: { role: 'backend' } });
    assert.deepEqual(keys, ['Bearer invite', 'Bearer seat']);
  });

  test(`${bridge}: closing the agent ends the bridge also while the hub has not answered`, async (ctx) => {
    const silent = await silentServer();
    const child = spawn(process.execPath, [dist(bridge, 'index')], {
      env: envFor({ code: 'MSH-AAA-111' }, 'invite', 'me', silent.url),
      stdio: ['pipe', 'ignore', 'ignore'],
      windowsHide: true,
    });
    ctx.after(() => {
      child.kill();
      silent.close();
    });
    await waitFor(() => silent.count() > 0, 'the bridge to ask the hub', 15_000);
    child.stdin.end();
    await waitFor(() => child.exitCode !== null, 'the bridge to exit', 10_000);
  });
}

test('the commit guard blocks a staged file that another agent locked', async () => {
  const room = await t.createRoom();
  const token = await room.join('me');
  await room.join('peer');
  await room.post('/locks', { action: 'acquire', agentId: 'peer', pattern: 'src/**' });
  const dir = path.join(t.dir, 'repo');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: dir });
  git('init', '-q');
  fs.writeFileSync(path.join(dir, 'free.txt'), 'x');
  git('add', '-A');
  const env = envFor(room, token, 'me');
  assert.equal((await run(guard, env, '', dir)).code, 0);
  fs.writeFileSync(path.join(dir, 'src', 'ملف.txt'), 'x');
  git('add', '-A');
  const res = await run(guard, env, '', dir);
  assert.equal(res.code, 2);
  assert.match(res.stderr, /ملف\.txt \(locked by peer/);
  assert.equal((await run(guard, { ...env, MESHDEV_BYPASS_GUARD: '1' }, '', dir)).code, 0);

  const silent = await silentServer();
  try {
    const slow = await run(guard, envFor(room, token, 'me', silent.url), '', dir);
    assert.equal(slow.code, 0);
    assert.ok(slow.ms < 8000, `took ${slow.ms} ms`);
  } finally {
    silent.close();
  }
});
