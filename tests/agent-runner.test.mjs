import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, test } from 'node:test';
import { WebSocketServer } from 'ws';
import { AgentRunnerController } from '../packages/desktop/src/agent-runner.ts';
import { sleep, startTestHub, waitFor } from './helpers.mjs';

// The real `claude` must never start here, so PATH is replaced with a folder that holds only a fake one.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'meshdev runner وكيل '));
const bin = path.join(root, 'bin');
const project = path.join(root, 'project folder');
const runsFile = path.join(root, 'runs.jsonl');
const oldPath = process.env.PATH;
let t;
let controller;
let logs;

const runs = () =>
  fs.existsSync(runsFile)
    ? fs.readFileSync(runsFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];
const started = () => runs().filter((r) => r.type === 'start');
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

before(async () => {
  fs.mkdirSync(bin);
  fs.mkdirSync(project);
  fs.writeFileSync(
    path.join(bin, 'fake-claude.js'),
    `const fs = require('fs');
     const log = (o) => fs.appendFileSync(process.env.FAKE_RUNS, JSON.stringify({ pid: process.pid, ...o }) + '\\n');
     let stdin = '';
     process.stdin.setEncoding('utf8');
     process.stdin.on('data', (d) => (stdin += d));
     const go = () => {
       log({ type: 'start', args: process.argv.slice(2), stdin, cwd: process.cwd(), token: process.env.MESHDEV_TOKEN });
       const text = Buffer.from('مرحبا');
       process.stdout.write(text.subarray(0, 3));
       setTimeout(() => process.stdout.write(text.subarray(3)), 60);
       setTimeout(() => { log({ type: 'end' }); process.exit(0); }, Number(process.env.FAKE_MS || 150));
     };
     process.stdin.on('end', go);`
  );
  // Same layout as the shim that npm writes for a global package.
  fs.writeFileSync(path.join(bin, 'claude.cmd'), '@"%~dp0\\node.exe" "%~dp0\\fake-claude.js" %*\r\n');
  fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}\nrequire(${JSON.stringify(path.join(bin, 'fake-claude.js'))});\n`, { mode: 0o755 });
  const system = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32') : '/usr/bin:/bin';
  process.env.PATH = [bin, path.dirname(process.execPath), system].join(path.delimiter);
  for (const dir of process.env.PATH.split(path.delimiter).filter((d) => d !== bin && fs.existsSync(d))) {
    assert.ok(!fs.readdirSync(dir).some((f) => /^claude(\.|$)/i.test(f)), `a real claude is in ${dir}, refusing to run`);
  }
  process.env.FAKE_RUNS = runsFile;
  t = await startTestHub();
});

afterEach(async () => {
  controller?.stop();
  await waitFor(() => started().every((r) => !alive(r.pid)), 'fake agents to stop');
  fs.rmSync(runsFile, { force: true });
  delete process.env.FAKE_MS;
});

after(async () => {
  process.env.PATH = oldPath;
  await t.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

function newController() {
  logs = [];
  controller = new AgentRunnerController((e) => logs.push(e), () => {}, () => {});
  return controller;
}

async function connected(extra = {}) {
  const room = await t.createRoom({ mode: 'divide' });
  const token = await room.join('claude-1');
  const c = newController();
  const opts = { mode: 'claude', hubUrl: t.hub.url, roomCode: room.code, token, agentId: 'claude-1', projectDir: project, ...extra };
  c.start(opts);
  await waitFor(() => c.getStatus().connected, 'runner to connect');
  return { c, room, opts };
}

test('a directive from the operator starts the agent once with its own seat token', async () => {
  const { c, room, opts } = await connected({ model: 'opus', effort: 'high' });
  const sent = await room.post('/messages', { senderId: 'human-operator', msgType: 'human_directive', body: 'افحص "الملف" & %PATH%', targetAgent: 'claude-1' });
  assert.ok(sent.status < 300, sent.text);
  const [run] = await waitFor(() => (runs().some((r) => r.type === 'end') ? started() : null), 'the fake agent');
  assert.equal(run.token, opts.token);
  assert.equal(fs.realpathSync(run.cwd), fs.realpathSync(project));
  assert.equal(run.args[0], '-p');
  assert.match(run.args[1], /افحص "الملف" & %PATH%/, 'text must arrive unchanged');
  assert.deepEqual(run.args.slice(2), ['--model', 'opus', '--effort', 'high']);
  await waitFor(() => !c.getStatus().busy, 'the runner to become idle');
  assert.equal(started().length, 1);
});

test('letters split between two output chunks stay readable in the log', async () => {
  const { c } = await connected();
  c.enqueueManual('x', 'hello');
  await waitFor(() => runs().some((r) => r.type === 'end') && !c.getStatus().busy, 'the fake agent');
  assert.equal(logs.filter((l) => l.level === 'out').map((l) => l.text).join(''), 'مرحبا');
});

test('a very long message still reaches the agent', async () => {
  const { c } = await connected();
  const long = 'س"'.repeat(20_000);
  c.enqueueManual('long', long);
  const [run] = await waitFor(() => (started().length ? started() : null), 'the fake agent');
  assert.ok(run.args.includes(long) || run.stdin === long);
});

test('STOP ALL pressed while a task is being prepared keeps the agent from starting', async () => {
  const { c } = await connected({ autoCheckpoint: true });
  c.enqueueManual('x', 'hello');
  c.emergencyKill();
  await sleep(1500);
  assert.deepEqual(started(), []);
  assert.equal(c.getStatus().running, false);
});

test('STOP ALL ends a running agent and clears the queue', async () => {
  process.env.FAKE_MS = '20000';
  const { c, room } = await connected();
  c.enqueueManual('one', 'one');
  c.enqueueManual('two', 'two');
  const [run] = await waitFor(() => (started().length ? started() : null), 'the fake agent');
  const res = await room.post('/emergency-stop');
  assert.ok(res.status < 300, res.text);
  await waitFor(() => !alive(run.pid), 'the agent to stop');
  await sleep(300);
  assert.equal(started().length, 1);
  assert.deepEqual([c.getStatus().running, c.getStatus().busy, c.getStatus().queueLength], [false, false, 0]);
});

test('restarting the runner never runs two agents at once and the new one can be stopped', async () => {
  process.env.FAKE_MS = '20000';
  const { c, opts } = await connected();
  c.enqueueManual('old', 'old');
  const [first] = await waitFor(() => (started().length ? started() : null), 'the first agent');
  c.stop();
  c.start({ ...opts });
  c.enqueueManual('new', 'new');
  c.enqueueManual('new 2', 'new 2');
  await waitFor(() => started().length === 2 && !alive(first.pid), 'the second agent');
  await sleep(500);
  assert.equal(started().length, 2, 'the queue must run one agent at a time');
  assert.equal(c.getStatus().busy, true);
  c.stop();
  await waitFor(() => !alive(started()[1].pid), 'the second agent to stop', 5000);
});

test('stopping while the connection is still opening does not crash the app', async () => {
  const silent = net.createServer(() => {});
  await new Promise((resolve) => silent.listen(0, '127.0.0.1', resolve));
  const c = newController();
  const opts = { mode: 'claude', hubUrl: `http://127.0.0.1:${silent.address().port}`, roomCode: 'MSH-X', token: 'x', agentId: 'claude-1', projectDir: project };
  c.start(opts);
  c.stop();
  c.start(opts);
  c.emergencyKill();
  await sleep(100);
  silent.close();
});

test('the runner reconnects after the hub drops the connection', async () => {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  let connections = 0;
  wss.on('connection', (ws) => {
    connections++;
    if (connections === 1) ws.terminate();
  });
  await new Promise((resolve) => wss.once('listening', resolve));
  const c = newController();
  c.start({ mode: 'claude', hubUrl: `http://127.0.0.1:${wss.address().port}`, roomCode: 'MSH-X', token: 'x', agentId: 'claude-1', projectDir: project });
  await waitFor(() => connections === 2 && c.getStatus().connected, 'the second connection');
  c.stop();
  wss.close();
});

test('unsafe model, effort, session and agent values are refused', () => {
  const c = newController();
  const base = { mode: 'claude', hubUrl: t.hub.url, roomCode: 'MSH-X', token: 'x', agentId: 'claude-1', projectDir: project };
  for (const bad of [{ model: 'a b' }, { model: '--help' }, { effort: 'x&calc' }, { sessionId: '$(x)' }, { agentId: 'a;b' }]) {
    assert.throws(() => c.start({ ...base, ...bad }), /Invalid/, JSON.stringify(bad));
  }
  assert.equal(c.getStatus().running, false);
});
