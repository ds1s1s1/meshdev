import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startHubServer } from '../packages/hub/dist/server.js';
import { AgentManager } from '../packages/runner/dist/index.js';
import { projectPath } from '../packages/runner/dist/policy.js';

const fakes = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fakes');
const RUNTIMES = ['claude-code', 'antigravity'];

let tmp;
let hub;

before(async () => {
  process.env.ANTHROPIC_API_KEY = 'test-api-key';
  process.env.MESHDEV_ADMIN_SECRET = 'test-admin-secret';
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'meshdev-runner-')));
  hub = await startHubServer({ port: 0, host: '127.0.0.1', dbPath: path.join(tmp, 'hub.sqlite') });
});

after(async () => {
  await hub?.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function until(what, check, ms = 10_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await sleep(20);
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A room with an empty project folder and a manager that is stopped when the test ends. */
function openRoom(t, { hubHandle = hub } = {}) {
  const { room, operatorSecret } = hubHandle.engine.createRoom({ name: 'Test' });
  const dir = fs.mkdtempSync(path.join(tmp, 'case-'));
  const projectDir = path.join(dir, 'project');
  fs.mkdirSync(projectDir);
  const manager = new AgentManager();
  const states = [];
  const logs = [];
  manager.on('state', (state) => states.push(state));
  manager.on('log', (log) => logs.push(log));
  t.after(() => manager.stopAll());

  const messages = () => hubHandle.engine.listMessages(room.code);
  return {
    code: room.code,
    dir,
    projectDir,
    manager,
    states,
    logs,
    operatorSecret,
    messages,
    spec(agentId, runtime, extra = {}) {
      const { flags = [], ...rest } = extra;
      const script = path.join(fakes, runtime === 'antigravity' ? 'antigravity.mjs' : 'claude.mjs');
      return {
        runtime,
        binary: process.execPath,
        binaryArgs: [script, path.join(dir, `${agentId}.log`), ...flags],
        hubUrl: hubHandle.url,
        roomCode: room.code,
        joinToken: operatorSecret,
        agentId,
        name: `Name of ${agentId}`,
        owner: 'Tester',
        role: 'general',
        projectDir,
        access: 'edit',
        stateDir: path.join(dir, `state-${agentId}`),
        ...rest,
      };
    },
    /** What the fake CLI saw. */
    seen(agentId, event) {
      const file = path.join(dir, `${agentId}.log`);
      if (!fs.existsSync(file)) return [];
      const entries = fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
      return entries.filter((entry) => !event || entry.event === event);
    },
    async say(body, targetAgent) {
      const res = await fetch(`${hubHandle.url}/api/rooms/${room.code}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${operatorSecret}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ senderId: 'human-operator', msgType: 'human_directive', body, targetAgent }),
      });
      assert.equal(res.status, 201, await res.clone().text());
      return (await res.json()).message.id;
    },
    answerTo(messageId, ms) {
      return until(`an answer to message ${messageId}`, () => messages().find((m) => m.replyTo === messageId)?.body, ms);
    },
    delivery(messageId) {
      return hubHandle.engine.db.prepare('SELECT state FROM deliveries WHERE message_id = ?').get(messageId)?.state;
    },
    state: (agentId) => manager.list().find((s) => s.agentId === agentId),
    permission: () => until('a permission question', () => manager.pendingPermissions()[0]),
  };
}

for (const runtime of RUNTIMES) {
  describe(runtime, { concurrency: true }, () => {
    test('answers a message that was waiting, then the next one in the same process and conversation', async (t) => {
      const room = openRoom(t);
      const spec = room.spec('one', runtime, { model: 'some-model', effort: 'low' });
      hub.engine.joinAgentWithToken(room.code, { agentId: 'one', name: 'One', runtime, owner: 'Tester', role: 'general', capabilities: [] });
      const waiting = await room.say('DO who');
      process.env[`LEAK_${runtime}`] = `token=${room.operatorSecret}`;
      t.after(() => delete process.env[`LEAK_${runtime}`]);
      const started = await room.manager.start(spec);
      assert.equal(started.error, null);

      const first = await room.answerTo(waiting);
      const second = await room.answerTo(await room.say('DO who'));
      assert.match(first, /^pid \d+ session \S+$/);
      assert.equal(second, first);
      const state = await until('idle', () => room.state('one').phase === 'idle' && room.state('one'));
      assert.equal(state.turns, 2);
      assert.equal(first.split(' ')[3], state.sessionId);
      assert.ok(state.lastTurnMs >= 0);

      const [{ argv, env, cwd }] = room.seen('one', 'start');
      assert.equal(fs.realpathSync.native(cwd), room.projectDir);
      const visible = JSON.stringify([argv, env]);
      assert.ok(!visible.includes(room.operatorSecret), 'the operator token reached the CLI');
      assert.ok(!visible.includes(state.agentToken), 'the agent token is visible in the process list');
      assert.doesNotMatch(visible, /test-api-key|test-admin-secret/);
      if (runtime === 'claude-code') {
        const config = fs.readFileSync(argv[argv.indexOf('--mcp-config') + 1], 'utf8');
        assert.equal(JSON.parse(config).mcpServers.meshdev.headers.Authorization, `Bearer ${state.agentToken}`);
        assert.ok(!config.includes(room.operatorSecret));
        assert.equal(argv[argv.indexOf('--model') + 1], 'some-model');
        assert.equal(argv[argv.indexOf('--effort') + 1], 'low');
        assert.match(argv[argv.indexOf('--append-system-prompt') + 1], /MeshDev room/);
      } else {
        const [{ params }] = room.seen('one', 'session/new');
        assert.equal(params.mcpServers[0].headers[0].value, `Bearer ${state.agentToken}`);
        assert.match(params._meta.antigravity.systemPrompt.append, /MeshDev room/);
        assert.deepEqual(room.seen('one', 'session/set_mode')[0].params.modeId, 'default');
        assert.deepEqual(
          room.seen('one', 'session/set_config_option').map((e) => e.params.value),
          ['some-model', 'low']
        );
      }

      await room.manager.stopAll();
      assert.equal(alive(Number(first.split(' ')[1])), false);
      assert.deepEqual(fs.readdirSync(spec.stateDir).filter((f) => f.endsWith('.json')), []);
      assert.equal(room.states.at(-1).phase, 'stopped');
      assert.deepEqual(room.manager.list(), []);
    });

    test('shows the answer while it is written', async (t) => {
      const room = openRoom(t);
      const events = [];
      const listen = (event) => event.type === 'agent.stream' && event.roomCode === room.code && events.push({ ...event.payload, at: performance.now() });
      hub.engine.on('event', listen);
      t.after(() => hub.engine.off('event', listen));
      await room.manager.start(room.spec('one', runtime));
      const text = Array.from({ length: 90 }, (_, i) => `w${i}`).join(' ');
      assert.equal(await room.answerTo(await room.say(`DO say ${text}`)), text);
      await until('the end event', () => events.at(-1)?.phase === 'end');

      assert.equal(new Set(events.map((e) => e.turnId)).size, 1);
      assert.deepEqual(events.map((e) => e.seq), events.map((_, i) => i));
      assert.equal(events[0].phase, 'thinking');
      const writing = events.filter((e) => e.phase === 'writing');
      assert.ok(writing.length >= 2, `only ${writing.length} updates`);
      const seconds = (events.at(-1).at - events[0].at) / 1000;
      assert.ok(events.length <= seconds * 5 + 2, `${events.length} updates in ${seconds} s are too many`);
      assert.ok(writing.every((e) => text.startsWith(e.text)));
      assert.equal(events.at(-1).text, text);
    });

    test('keeps Arabic whole when it arrives in pieces', async (t) => {
      const room = openRoom(t);
      await room.manager.start(room.spec('one', runtime));
      const text = 'السلام عليكم، هذا نص عربي طويل شوي 🌴 ورموز « ٪ ».';
      assert.equal(await room.answerTo(await room.say(`DO pieces ${text}`)), `${text}\u2028.`);
    });

    test('asks before a command: deny, allow, and always for that exact command', async (t) => {
      const room = openRoom(t);
      const closed = [];
      room.manager.on('permission-closed', ({ id }) => closed.push(id));
      await room.manager.start(room.spec('one', runtime));

      const denied = await room.say('DO command npm test');
      const ask = await room.permission();
      assert.equal(ask.kind, 'command');
      assert.equal(ask.title, 'npm test');
      assert.match(ask.detail, /npm test/);
      assert.equal(room.state('one').phase, 'waiting');
      assert.equal(room.manager.answerPermission(ask.id, 'deny'), true);
      assert.equal(room.manager.answerPermission(ask.id, 'allow'), false);
      assert.match(await room.answerTo(denied), /The user said no|denied without a reason/);

      const allowed = await room.say('DO command npm test');
      room.manager.answerPermission((await room.permission()).id, 'allow');
      assert.equal(await room.answerTo(allowed), 'allowed');

      const always = await room.say('DO command npm test');
      room.manager.answerPermission((await room.permission()).id, 'always');
      assert.equal(await room.answerTo(always), 'allowed');
      assert.equal(await room.answerTo(await room.say('DO command npm test')), 'allowed');

      const other = await room.say('DO command npm test -- --watch');
      room.manager.answerPermission((await room.permission()).id, 'deny');
      assert.notEqual(await room.answerTo(other), 'allowed');
      assert.equal(closed.length, 4);
      assert.deepEqual(room.manager.pendingPermissions(), []);
    });

    test('reserves files it edits and leaves files of teammates alone', async (t) => {
      const room = openRoom(t);
      const join = { name: 'Sami', runtime: 'claude-code', owner: 'Omar', role: 'general', capabilities: [] };
      hub.engine.joinAgentWithToken(room.code, { ...join, agentId: 'sami' });
      hub.engine.acquireLock(room.code, { agentId: 'sami', pattern: 'src/taken.js' });
      const held = [];
      const listen = (event) => {
        if (event.type === 'lock.updated' && event.roomCode === room.code) held.push(event.payload.map((l) => `${l.agentId}:${l.pattern}`));
      };
      hub.engine.on('event', listen);
      t.after(() => hub.engine.off('event', listen));
      fs.mkdirSync(path.join(room.projectDir, 'src'));
      await room.manager.start(room.spec('one', runtime));

      const free = path.join(room.projectDir, 'src', 'free.js');
      const taken = path.join(room.projectDir, 'src', 'taken.js');
      const answer = await room.answerTo(await room.say(`DO edit ${free} + ${taken}`, 'one'));
      assert.match(answer, /^allowed \| .*src\/taken\.js is being edited by Sami \(sami\)/);
      assert.ok(held.some((locks) => locks.includes('one:src/free.js')));
      await until('the lock to be released', () => hub.engine.listLocks(room.code).every((l) => l.agentId === 'sami'));
      assert.deepEqual(room.manager.pendingPermissions(), []);
    });

    test('asks before an edit outside the project or inside .git', async (t) => {
      const room = openRoom(t);
      await room.manager.start(room.spec('one', runtime));
      for (const file of [path.join(room.dir, 'outside.txt'), path.join(room.projectDir, '..', 'outside.txt'), path.join(room.projectDir, '.git', 'config')]) {
        const id = await room.say(`DO edit ${file}`);
        const ask = await room.permission();
        assert.equal(ask.kind, 'edit');
        assert.equal(path.normalize(ask.title), path.normalize(file));
        room.manager.answerPermission(ask.id, 'allow');
        assert.equal(await room.answerTo(id), 'allowed');
      }
    });

    test('follows the access level', async (t) => {
      const room = openRoom(t);
      await room.manager.start(room.spec('reader', runtime, { access: 'read' }));
      await room.manager.start(room.spec('boss', runtime, { access: 'full' }));
      const file = path.join(room.projectDir, 'a.txt');
      const outside = path.join(room.dir, 'b.txt');
      assert.match(await room.answerTo(await room.say(`DO edit ${file}`, 'reader')), /only read/);
      assert.match(await room.answerTo(await room.say('DO command npm test', 'reader')), /only read/);
      assert.equal(await room.answerTo(await room.say(`DO read ${outside}`, 'reader')), 'allowed');
      assert.equal(await room.answerTo(await room.say(`DO edit ${file} + ${outside}`, 'boss')), 'allowed | allowed');
      assert.equal(await room.answerTo(await room.say('DO command npm test', 'boss')), 'allowed');
      assert.equal(await room.answerTo(await room.say('DO fetch https://example.com', 'boss')), 'allowed');
    });

    test('stops one turn and keeps the process', async (t) => {
      const room = openRoom(t);
      await room.manager.start(room.spec('one', runtime));
      const who = await room.answerTo(await room.say('DO who'));
      const id = await room.say('DO count');
      await until('writing', () => room.state('one').phase === 'writing');
      await room.manager.interrupt(room.state('one').key);
      await until('the message to be cancelled', () => room.delivery(id) === 'cancelled');
      assert.equal(room.messages().some((m) => m.replyTo === id), false);
      assert.equal(await room.answerTo(await room.say('DO who')), who);
    });

    test('stops at once when the room is stopped, also with a question open', async (t) => {
      const room = openRoom(t);
      await room.manager.start(room.spec('one', runtime));
      await room.manager.start(room.spec('two', runtime));
      const counting = await room.say('DO count', 'one');
      const asking = await room.say('DO command npm test', 'two');
      await room.permission();
      await until('writing', () => room.state('one').phase === 'writing');
      hub.engine.emergencyStop(room.code);
      await until('both agents to rest', () => room.manager.list().every((s) => s.phase === 'idle'), 2000);
      assert.deepEqual(room.manager.pendingPermissions(), []);
      assert.equal(room.delivery(counting), 'cancelled');
      assert.equal(room.delivery(asking), 'cancelled');
      hub.engine.resumeRoom(room.code);
      assert.equal(await room.answerTo(await room.say('DO say alive', 'one')), 'alive');
    });

    test('continues the conversation after a crash', async (t) => {
      const room = openRoom(t);
      await room.manager.start(room.spec('one', runtime));
      const [, pid, , session] = (await room.answerTo(await room.say('DO who'))).split(' ');
      assert.equal(await room.answerTo(await room.say('DO crash-once')), 'back again');
      const [, newPid, , sameSession] = (await room.answerTo(await room.say('DO who'))).split(' ');
      assert.notEqual(newPid, pid);
      assert.equal(sameSession, session);
    });

    test('gives up after three crashes in a row and starts again when asked', async (t) => {
      const room = openRoom(t);
      const spec = room.spec('one', runtime);
      await room.manager.start(spec);
      await room.say('DO crash');
      const state = await until('the error', () => room.state('one').phase === 'error' && room.state('one'));
      assert.equal(state.error.code, 'crashed');
      assert.match(state.error.detail, /boom/);
      const crashes = room.seen('one', 'crash').length;
      assert.ok(crashes <= 3, `${crashes} crashes`);
      await sleep(300);
      assert.equal(room.seen('one', 'crash').length, crashes);
      hub.engine.emergencyStop(room.code);
      hub.engine.resumeRoom(room.code);
      assert.equal((await room.manager.start(spec)).error, null);
      assert.equal(await room.answerTo(await room.say('DO say better')), 'better');
    });

    test('waits for the usage limit to pass and then answers by itself', async (t) => {
      const room = openRoom(t);
      await room.manager.start(room.spec('one', runtime));
      const id = await room.say('DO limit-once');
      const state = await until('cooldown', () => room.state('one').phase === 'cooldown' && room.state('one'));
      assert.equal(state.error.code, 'rate_limit');
      assert.ok(Date.parse(state.cooldownUntil) > Date.now());
      await until('the room to know', () => hub.engine.getAgent(room.code, 'one').cooldownUntil);
      assert.equal(await room.answerTo(id), 'limit is over');
      assert.equal(hub.engine.getAgent(room.code, 'one').cooldownUntil, null);
      assert.equal(room.state('one').cooldownUntil, null);
    });

    test('says when nobody is signed in', async (t) => {
      const room = openRoom(t);
      const state = await room.manager.start(room.spec('one', runtime, { flags: ['--fake-signed-out'] }));
      assert.equal(state.phase, 'error');
      assert.equal(state.error.code, 'login_required');

      await room.manager.start(room.spec('two', runtime));
      await room.say('DO signed-out', 'two');
      await until('the error', () => room.state('two').error?.code === 'login_required');
    });

    test('reports a turn the CLI could not finish', async (t) => {
      const room = openRoom(t);
      await room.manager.start(room.spec('one', runtime));
      assert.match(await room.answerTo(await room.say('DO fail The service is down')), /could not finish.*The service is down/);
      assert.equal(await room.answerTo(await room.say('DO say fine')), 'fine');
    });

    test('continues an earlier conversation, or starts a new one when it is gone', async (t) => {
      const room = openRoom(t);
      await room.manager.start(room.spec('one', runtime, { sessionId: 'earlier' }));
      assert.match(await room.answerTo(await room.say('DO who')), /session earlier$/);
      assert.match(room.seen('one', 'prompt')[0].prompt, /You are "Name of one"/);
      assert.doesNotMatch(await room.answerTo(await room.say('DO who')) + room.seen('one', 'prompt')[1].prompt, /You are "Name/);

      await room.manager.start(room.spec('two', runtime, { sessionId: 'gone-1' }));
      assert.doesNotMatch(await room.answerTo(await room.say('DO who', 'two')), /gone/);
    });

    test('leaves nothing running, not even what the CLI started', async (t) => {
      const room = openRoom(t);
      await room.manager.start(room.spec('one', runtime));
      const child = Number((await room.answerTo(await room.say('DO spawn'))).split(' ')[1]);
      const id = await room.say('DO hang');
      await until('the turn to start', () => room.seen('one', 'prompt').length === 2);
      assert.ok(alive(child));
      await room.manager.stopAll();
      assert.equal(alive(child), false);
      assert.equal(alive(room.seen('one', 'start')[0].pid), false);
      // The message is kept for the next start.
      assert.equal(room.delivery(id), 'pending');
      assert.equal(hub.engine.listLocks(room.code).length, 0);
    });
  });
}

describe('runner', { concurrency: true }, () => {
  test('two agents work at the same time', async (t) => {
    const room = openRoom(t);
    await Promise.all(RUNTIMES.map((runtime) => room.manager.start(room.spec(runtime, runtime))));
    const ids = await Promise.all(RUNTIMES.map((runtime) => room.say('DO command npm test', runtime)));
    const asks = await until('both questions', () => room.manager.pendingPermissions().length === 2 && room.manager.pendingPermissions());
    for (const ask of asks) room.manager.answerPermission(ask.id, 'allow');
    assert.deepEqual(await Promise.all(ids.map((id) => room.answerTo(id))), ['allowed', 'allowed']);
  });

  test('takes a snapshot before each turn that may edit', async (t) => {
    const room = openRoom(t);
    let snapshots = 0;
    const beforeTurn = async () => {
      snapshots++;
      throw new Error('disk full');
    };
    await room.manager.start(room.spec('one', 'claude-code', { beforeTurn }));
    assert.equal(await room.answerTo(await room.say('DO say ok')), 'ok');
    assert.equal(snapshots, 1);
    assert.ok(room.logs.some((log) => log.level === 'warn' && log.text.includes('disk full')));
  });

  test('an answer survives a hub that goes away and comes back', async (t) => {
    const dbPath = path.join(tmp, 'restart.sqlite');
    const first = await startHubServer({ port: 0, host: '127.0.0.1', dbPath });
    const room = openRoom(t, { hubHandle: first });
    await room.manager.start(room.spec('one', 'claude-code'));
    const id = await room.say('DO command npm test');
    const ask = await room.permission();
    await first.close();
    room.manager.answerPermission(ask.id, 'allow');
    await until('the lost connection to show', () => room.state('one').error?.code === 'hub_unreachable');
    const second = await startHubServer({ port: first.port, host: '127.0.0.1', dbPath });
    t.after(async () => {
      await room.manager.stopAll();
      await second.close();
    });
    await until('the answer', () => second.engine.listMessages(room.code).some((m) => m.replyTo === id && m.body === 'allowed'));
    await until('idle again', () => room.state('one').phase === 'idle' && room.state('one').error === null);
    const next = await room.say('DO say hello again');
    await until('the next answer', () => second.engine.listMessages(room.code).some((m) => m.replyTo === next && m.body === 'hello again'));
  });

  test('says when the room cannot be reached and still stops quickly', async (t) => {
    const room = openRoom(t);
    const state = await room.manager.start(room.spec('one', 'claude-code', { hubUrl: 'http://127.0.0.1:9' }));
    assert.equal(state.error.code, 'hub_unreachable');
    const before = Date.now();
    await room.manager.stopAll();
    assert.ok(Date.now() - before < 2000);
  });

  test('keeps its identity with the token from an earlier run', async (t) => {
    const room = openRoom(t);
    const spec = room.spec('one', 'claude-code');
    const { agentToken } = await room.manager.start(spec);
    const again = await room.manager.start({ ...spec, agentToken, joinToken: 'wrong' });
    assert.equal(again.agentToken, agentToken);
    assert.equal(again.error, null);
    assert.equal(room.manager.list().length, 1);
    assert.equal(room.seen('one', 'start').filter(({ pid }) => alive(pid)).length, 1);
  });

  test('says when the program is missing or cannot be started directly', async (t) => {
    const room = openRoom(t);
    const missing = await room.manager.start(room.spec('one', 'claude-code', { binary: path.join(room.dir, 'claude.exe') }));
    assert.equal(missing.error.code, 'not_installed');

    const script = path.join(room.dir, 'other.cmd');
    fs.writeFileSync(script, '@echo hello\r\n');
    const unknown = await room.manager.start(room.spec('two', 'claude-code', { binary: script }));
    assert.equal(unknown.error.code, 'not_installed');
    assert.match(unknown.error.detail, /Choose the \.exe/);
    assert.deepEqual(fs.readdirSync(path.join(room.dir, 'state-two')), []);
  });

  test('starts the program behind an npm .cmd file', async (t) => {
    const room = openRoom(t);
    const shim = path.join(room.dir, 'claude.cmd');
    const target = path.join(room.dir, 'node_modules', 'claude', 'cli.js');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(path.join(room.dir, 'node_modules', 'claude', 'package.json'), '{"type":"module"}');
    fs.writeFileSync(target, `await import(${JSON.stringify(new URL(`file:///${path.join(fakes, 'claude.mjs').replaceAll('\\', '/')}`))});\n`);
    fs.writeFileSync(
      shim,
      '@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\n' +
        'endLocal & "%_prog%"  "%dp0%\\node_modules\\claude\\cli.js" %*\r\n'
    );
    await room.manager.start(room.spec('one', 'claude-code', { binary: shim, binaryArgs: [path.join(room.dir, 'one.log')] }));
    assert.equal(await room.answerTo(await room.say('DO say a & b "c" %PATH%')), 'a & b "c" %PATH%');
  });

  test('a program that only starts and stops an agent can exit', async (t) => {
    const room = openRoom(t);
    const spec = { ...room.spec('one', 'claude-code'), beforeTurn: undefined };
    const code = `
      const { AgentManager } = await import(${JSON.stringify(new URL('../packages/runner/dist/index.js', import.meta.url))});
      const manager = new AgentManager();
      const state = await manager.start(${JSON.stringify(spec)});
      await manager.stopAll();
      console.log(state.phase);`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
    let output = '';
    child.stdout.on('data', (data) => (output += data));
    const exit = await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(10_000, 'still running', { ref: false })]);
    child.kill();
    assert.equal(exit, 0);
    assert.equal(output.trim(), 'idle');
  });

  test('compares paths after following links', () => {
    const project = path.join(tmp, 'Paths', 'Project');
    const outside = path.join(tmp, 'Paths', 'Outside');
    fs.mkdirSync(path.join(project, 'src'), { recursive: true });
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(project, 'link'), 'junction');
    fs.symlinkSync(path.join(tmp, 'nowhere'), path.join(project, 'broken'), 'junction');
    assert.equal(projectPath(project, 'src/new/file.js'), 'src/new/file.js');
    assert.equal(projectPath(project, path.join(project, 'src', 'a.js')), 'src/a.js');
    assert.equal(projectPath(project, 'src/../../Outside/a.js'), null);
    assert.equal(projectPath(project, 'link/a.js'), null);
    assert.equal(projectPath(project, 'broken/a.js'), null);
    assert.equal(projectPath(project, `${project}-other/a.js`), null);
    assert.equal(projectPath(project, project), null);
    assert.equal(projectPath(project, 'a\0b'), null);
    if (process.platform === 'win32') {
      assert.equal(projectPath(project.toUpperCase(), path.join(project, 'src', 'a.js')), 'src/a.js');
      assert.equal(projectPath(project, 'src/a.js:hidden'), null);
      assert.equal(projectPath(project, 'Z:\\src\\a.js'), null);
    }
  });
});
