import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'desktop');
const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'meshdev-desktop-')));
const parallel = { concurrency: true };

/** Stands in for the runner, so no CLI starts. It keeps what the app asked for. */
const FAKE_RUNNER = `
  import { EventEmitter } from 'node:events';
  export class AgentManager extends EventEmitter {
    static specs = [];
    states = new Map();
    async start(spec) {
      AgentManager.specs.push(spec);
      const key = spec.roomCode + ':' + spec.agentId;
      const state = { key, roomCode: spec.roomCode, agentId: spec.agentId, runtime: spec.runtime, phase: 'idle', detail: '',
        agentToken: spec.agentToken ?? 'token-of-' + spec.agentId, sessionId: spec.sessionId ?? 'session-1', error: null, turns: 0 };
      this.states.set(key, state);
      this.emit('state', state);
      return state;
    }
    async stop(key) { this.states.delete(key); }
    async stopAll() { this.states.clear(); }
    list() { return [...this.states.values()]; }
    pendingPermissions() { return []; }
  }`;

let app;

before(async () => {
  const esbuild = createRequire(path.join(desktop, 'package.json'))('esbuild');
  const fake = path.join(temp, 'fake-runner.mjs');
  fs.writeFileSync(fake, FAKE_RUNNER);
  const outfile = path.join(temp, 'app.mjs');
  await esbuild.build({
    stdin: {
      contents: `
        ${['git-ops', 'store', 'names', 'tools', 'network', 'connect-editor', 'messages', 'rooms', 'attachments', 'update'].map((m) => `export * from './${m}.js';`).join('\n')}
        export { AgentManager } from '@meshdev/runner';`,
      resolveDir: path.join(desktop, 'src'),
      loader: 'ts',
    },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    alias: { '@meshdev/runner': fake },
    external: ['bufferutil', 'utf-8-validate'],
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    logLevel: 'error',
  });
  app = await import(pathToFileURL(outfile).href);
  app.setLang('en');
});

after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 }));

const newDir = (name = 'dir') => fs.mkdtempSync(path.join(temp, `${name}-`));
const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');
const write = (dir, file, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
const has = (dir, file) => fs.existsSync(path.join(dir, file));

function newRepo() {
  const dir = newDir('repo');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@localhost');
  git(dir, 'config', 'core.autocrlf', 'false');
  return dir;
}

function commitAll(dir, message = 'work') {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', message);
}

describe('snapshots', parallel, () => {
  test('a restore brings back edited, deleted and new files, and can be undone', async () => {
    const dir = newRepo();
    write(dir, 'a.txt', 'one\n');
    write(dir, 'مجلد/ملف عربي.txt', 'قديم\n');
    write(dir, 'gone.txt', 'keep me\n');
    commitAll(dir);
    write(dir, 'staged.txt', 'staged\n');
    git(dir, 'add', 'staged.txt');
    write(dir, 'جديد.txt', 'new and not committed\n');
    const index = fs.readFileSync(path.join(dir, '.git', 'index'));
    const status = git(dir, 'status', '--porcelain', '-z');

    await app.takeSnapshot(dir, 'قبل رد Claude');
    assert.equal(git(dir, 'status', '--porcelain', '-z'), status);
    const [saved] = await app.listSnapshots(dir);
    assert.equal(saved.label, 'قبل رد Claude');
    assert.ok(Math.abs(Date.parse(saved.at) - Date.now()) < 60_000);

    write(dir, 'a.txt', 'two\n');
    write(dir, 'مجلد/ملف عربي.txt', 'تعديل\n');
    fs.rmSync(path.join(dir, 'gone.txt'));
    fs.rmSync(path.join(dir, 'جديد.txt'));
    write(dir, 'agent/made/this.txt', 'agent\n');

    const res = await app.restoreSnapshot(dir, saved.id);
    assert.equal(res.ok, true, res.message);
    assert.equal(read(dir, 'a.txt'), 'one\n');
    assert.equal(read(dir, 'مجلد/ملف عربي.txt'), 'قديم\n');
    assert.equal(read(dir, 'gone.txt'), 'keep me\n');
    assert.equal(read(dir, 'جديد.txt'), 'new and not committed\n');
    assert.equal(has(dir, 'agent'), false);
    assert.equal(git(dir, 'stash', 'list'), '');
    assert.equal(git(dir, 'diff', '--cached', '--name-only').trim(), 'staged.txt');
    assert.ok(index.length > 0);

    const [undo] = await app.listSnapshots(dir);
    assert.notEqual(undo.id, saved.id);
    assert.equal((await app.restoreSnapshot(dir, undo.id)).ok, true);
    assert.equal(read(dir, 'a.txt'), 'two\n');
    assert.equal(read(dir, 'مجلد/ملف عربي.txt'), 'تعديل\n');
    assert.equal(read(dir, 'agent/made/this.txt'), 'agent\n');
    assert.equal(has(dir, 'gone.txt'), false);
  });

  test('the index is byte for byte the same', async () => {
    const dir = newRepo();
    write(dir, 'a.txt', 'one\n');
    commitAll(dir);
    write(dir, 'a.txt', 'two\n');
    write(dir, 'b.txt', 'new\n');
    const before = fs.readFileSync(path.join(dir, '.git', 'index'));
    await app.takeSnapshot(dir, 'x');
    write(dir, 'a.txt', 'three\n');
    await app.restoreSnapshot(dir, (await app.listSnapshots(dir))[0].id);
    assert.equal(read(dir, 'a.txt'), 'two\n');
    assert.deepEqual(fs.readFileSync(path.join(dir, '.git', 'index')), before);
  });

  test('works before the first commit', async () => {
    const dir = newRepo();
    write(dir, 'a.txt', 'one\n');
    await app.takeSnapshot(dir, 'x');
    const [saved] = await app.listSnapshots(dir);
    write(dir, 'a.txt', 'two\n');
    write(dir, 'b.txt', 'b\n');
    assert.equal((await app.restoreSnapshot(dir, saved.id)).ok, true);
    assert.equal(read(dir, 'a.txt'), 'one\n');
    assert.equal(has(dir, 'b.txt'), false);
    assert.throws(() => git(dir, 'rev-parse', '--verify', '-q', 'HEAD'));
  });

  test('ignored files stay, even when the ignore rules changed in between', async () => {
    const dir = newRepo();
    write(dir, '.gitignore', '.env\n');
    write(dir, 'a.txt', 'one\n');
    write(dir, '.env', 'SECRET=1\n');
    commitAll(dir);
    write(dir, 'a.txt', 'two\n');
    await app.takeSnapshot(dir, 'x');
    const [saved] = await app.listSnapshots(dir);

    fs.rmSync(path.join(dir, '.gitignore'));
    write(dir, 'a.txt', 'three\n');
    assert.equal((await app.restoreSnapshot(dir, saved.id)).ok, true);
    assert.equal(read(dir, '.env'), 'SECRET=1\n');
    assert.equal(read(dir, '.gitignore'), '.env\n');
    assert.equal(read(dir, 'a.txt'), 'two\n');
  });

  test('a file that became ignored later is saved before it is replaced', async () => {
    const dir = newRepo();
    write(dir, 'settings.json', 'old\n');
    await app.takeSnapshot(dir, 'x');
    const [saved] = await app.listSnapshots(dir);
    write(dir, '.gitignore', 'settings.json\n');
    write(dir, 'settings.json', 'typed by the user\n');
    assert.equal((await app.restoreSnapshot(dir, saved.id)).ok, true);
    assert.equal(read(dir, 'settings.json'), 'old\n');
    assert.equal((await app.restoreSnapshot(dir, (await app.listSnapshots(dir))[0].id)).ok, true);
    assert.equal(read(dir, 'settings.json'), 'typed by the user\n');
  });

  test('nothing new makes no snapshot, and only 30 are kept', async () => {
    const dir = newRepo();
    write(dir, 'a.txt', '0\n');
    await Promise.all([app.takeSnapshot(dir, 'first'), app.takeSnapshot(dir, 'second')]);
    assert.equal((await app.listSnapshots(dir)).length, 1);
    const [ref] = git(dir, 'for-each-ref', '--format=%(refname)', 'refs/meshdev').trim().split('\n');
    const old = Array.from({ length: 30 }, (_, i) => `create ${path.posix.dirname(ref)}/${1600000000000 + i} ${ref}\n`);
    execFileSync('git', ['update-ref', '--stdin'], { cwd: dir, input: old.join('') });
    write(dir, 'a.txt', '1\n');
    await app.takeSnapshot(dir, 'newest');
    const list = await app.listSnapshots(dir);
    assert.equal(list.length, 30);
    assert.equal(list[0].label, 'newest');
    assert.equal(list[29].id, '1600000000002');
  });

  test('a project inside a bigger repository leaves the rest alone', async () => {
    const root = newRepo();
    write(root, 'outside.txt', 'one\n');
    write(root, 'app/in.txt', 'one\n');
    commitAll(root);
    const dir = path.join(root, 'app');
    write(dir, 'in.txt', 'two\n');
    await app.takeSnapshot(dir, 'x');
    const [saved] = await app.listSnapshots(dir);
    write(root, 'outside.txt', 'changed\n');
    write(root, 'outside-new.txt', 'new\n');
    write(dir, 'in.txt', 'three\n');
    assert.equal((await app.restoreSnapshot(dir, saved.id)).ok, true);
    assert.equal(read(dir, 'in.txt'), 'two\n');
    assert.equal(read(root, 'outside.txt'), 'changed\n');
    assert.equal(has(root, 'outside-new.txt'), true);
    assert.deepEqual(await app.listSnapshots(root), []);
    assert.deepEqual((await app.getWorkingDiff(dir)).files.map((f) => f.path), ['in.txt']);
  });

  test('node_modules without a .gitignore is left out', async () => {
    const dir = newRepo();
    write(dir, 'index.js', '1\n');
    write(dir, 'node_modules/x/index.js', 'x\n');
    await app.takeSnapshot(dir, 'x');
    const ref = git(dir, 'for-each-ref', '--format=%(refname)', 'refs/meshdev').trim();
    assert.equal(git(dir, 'ls-tree', '-r', '--name-only', ref).trim(), 'index.js');
    write(dir, 'index.js', '2\n');
    await app.restoreSnapshot(dir, (await app.listSnapshots(dir))[0].id);
    assert.equal(read(dir, 'node_modules/x/index.js'), 'x\n');
  });

  test('a folder without git is reported and stays without git', async () => {
    const dir = newDir();
    write(dir, 'a.txt', 'one\n');
    await app.takeSnapshot(dir, 'x');
    assert.deepEqual(await app.listSnapshots(dir), []);
    const res = await app.restoreSnapshot(dir, '1700000000000');
    assert.equal(res.ok, false);
    assert.match(res.message, /does not use Git/);
    assert.match((await app.getWorkingDiff(dir)).error, /does not use Git/);
    assert.equal((await app.getGitStatus(dir)).isRepo, false);
    assert.equal(has(dir, '.git'), false);
  });
});

describe('git', parallel, () => {
  test('createTaskBranch goes to an existing branch without moving it', async () => {
    const dir = newRepo();
    write(dir, 'a.txt', 'one\n');
    commitAll(dir);
    assert.deepEqual(await app.createTaskBranch(dir, 'Sara', 'T-1'), { ok: true, branch: 'ai/sara/t-1' });
    write(dir, 'a.txt', 'work on the branch\n');
    commitAll(dir);
    const tip = git(dir, 'rev-parse', 'HEAD');
    git(dir, 'switch', '-q', 'main');
    assert.equal((await app.createTaskBranch(dir, 'Sara', 'T-1')).ok, true);
    assert.equal(git(dir, 'rev-parse', 'HEAD'), tip);
    assert.equal(read(dir, 'a.txt'), 'work on the branch\n');
  });

  test('the working diff has new, changed and deleted files, and notes for the rest', async () => {
    const dir = newRepo();
    write(dir, 'src/a.js', 'one\ntwo\nthree\n');
    write(dir, 'gone.txt', 'bye\n');
    fs.writeFileSync(path.join(dir, 'image.png'), Buffer.from([0, 1, 2, 3]));
    write(dir, 'big.txt', 'x\n');
    commitAll(dir);
    write(dir, 'src/a.js', 'one\n2\nthree\n');
    fs.rmSync(path.join(dir, 'gone.txt'));
    fs.writeFileSync(path.join(dir, 'image.png'), Buffer.from([0, 9, 9, 9]));
    write(dir, 'big.txt', 'line\n'.repeat(5000));
    write(dir, 'ملف جديد.md', 'مرحبا\nسطر\n');
    fs.writeFileSync(path.join(dir, 'new.bin'), Buffer.from([1, 0, 2]));

    const diff = await app.getWorkingDiff(dir);
    assert.equal(diff.ok, true);
    assert.equal(diff.branch, 'main');
    const of = Object.fromEntries(diff.files.map((f) => [f.path, f]));
    assert.deepEqual(of['src/a.js'], { path: 'src/a.js', added: 1, removed: 1, diff: ['@@ -1,3 +1,3 @@', ' one', '-two', '+2', ' three'] });
    assert.deepEqual(of['gone.txt'].diff, ['@@ -1 +0,0 @@', '-bye']);
    assert.deepEqual(of['ملف جديد.md'], { path: 'ملف جديد.md', added: 2, removed: 0, diff: ['@@ -0,0 +1,2 @@', '+مرحبا', '+سطر'] });
    for (const file of ['image.png', 'big.txt', 'new.bin']) {
      assert.equal(of[file].diff.length, 1, file);
      assert.doesNotMatch(of[file].diff[0], /^[+\-@ ]/);
    }
    const status = await app.getGitStatus(dir);
    assert.equal(status.dirtyCount, 6);
    assert.match(status.commitSha, /^[0-9a-f]{7}$/);
  });

  test('merging: conflicts change nothing, a clean merge works', async () => {
    const dir = newRepo();
    write(dir, 'a.txt', 'one\n');
    commitAll(dir);
    git(dir, 'switch', '-q', '-c', 'other');
    write(dir, 'a.txt', 'theirs\n');
    write(dir, 'b.txt', 'b\n');
    commitAll(dir);
    git(dir, 'switch', '-q', 'main');
    git(dir, 'switch', '-q', '-c', 'mine');
    write(dir, 'a.txt', 'mine\n');
    commitAll(dir);

    const conflict = await app.mergeBranch(dir, 'other');
    assert.equal(conflict.ok, false);
    assert.match(conflict.message, /a\.txt/);
    assert.equal(git(dir, 'status', '--porcelain'), '');
    assert.equal(read(dir, 'a.txt'), 'mine\n');

    git(dir, 'switch', '-q', 'main');
    assert.equal((await app.mergeBranch(dir, 'other', true)).ok, true);
    assert.equal(has(dir, 'b.txt'), false);
    assert.equal((await app.mergeBranch(dir, 'other')).ok, true);
    assert.equal(read(dir, 'a.txt'), 'theirs\n');
    assert.equal((await app.mergeBranch(dir, 'nope')).ok, false);
    assert.deepEqual((await app.getBranchDiff(dir, 'mine')).files.map((f) => f.path), ['a.txt']);
  });

  test('saving leaves files with secrets out, also in the first commit', async () => {
    const dir = newRepo();
    write(dir, 'a.txt', 'one\n');
    write(dir, '.env', 'SECRET=1\n');
    write(dir, 'sub/.env.local', 'SECRET=1\n');
    write(dir, '.mcp.json', '{}');
    const res = await app.commitAndPush(dir, 'أول حفظ');
    assert.equal(res.ok, true, res.message);
    assert.equal(git(dir, 'ls-tree', '-r', '--name-only', 'HEAD').trim(), 'a.txt');
    assert.equal(git(dir, 'log', '-1', '--format=%s').trim(), 'أول حفظ');
    assert.match((await app.commitAndPush(dir, 'x')).message, /nothing new/);
  });
});

test('settings file', async (t) => {
  const vault = { encrypt: (s) => Buffer.from([...s].reverse().join('')), decrypt: (b) => [...b.toString()].reverse().join('') };
  const seal = (s) => `enc:v1:${vault.encrypt(s).toString('base64')}`;
  const file = (dir) => path.join(dir, 'meshdev-desktop.json');
  const old = {
    role: 'host',
    lang: 'en',
    hubUrl: 'http://127.0.0.1:3847',
    roomCode: 'MSH-AAA-111',
    token: seal('invite-a'),
    operatorToken: seal('operator-a'),
    agentToken: seal('agent-a'),
    roomName: 'جلسة العمل',
    projectDir: 'A:\\project',
    displayName: 'سارة',
    agentId: 'agy-sara',
    squadRole: 'architect',
    model: 'gemini-4-neon',
    port: 4999,
    muted: true,
    savedRooms: [
      { hubUrl: 'http://127.0.0.1:3847', roomCode: 'MSH-AAA-111', token: seal('invite-a'), agentToken: seal('agent-a'), roomName: 'جلسة العمل', role: 'host' },
      { hubUrl: 'http://100.70.1.2:3847', roomCode: 'MSH-BBB-222', token: seal('invite-b'), roomName: 'Friends', role: 'guest' },
    ],
  };

  await t.test('version 0.1 rooms and preferences are kept', () => {
    const dir = newDir();
    fs.writeFileSync(file(dir), JSON.stringify(old));
    const { data } = new app.Store(dir, vault);
    assert.deepEqual([data.lang, data.ownerName, data.muted, data.port], ['en', 'سارة', true, 4999]);
    assert.deepEqual(data.rooms.map((r) => [r.roomCode, r.isHost, r.roomName]), [
      ['MSH-AAA-111', true, 'جلسة العمل'],
      ['MSH-BBB-222', false, 'Friends'],
    ]);
    const again = new app.Store(dir, vault);
    assert.deepEqual(again.data, data);
    const [host, guest] = again.data.rooms;
    assert.equal(host.agents[0].agentId, 'agy-sara');
    assert.equal(host.agents[0].runtime, 'antigravity');
    assert.equal(again.unseal(host.agents[0].sealedToken), 'agent-a');
    assert.equal(again.unseal(guest.sealedInvite), 'invite-b');
    const copy = fs.readdirSync(dir).find((f) => f.includes('.0.1-'));
    assert.deepEqual(JSON.parse(read(dir, copy)), old);
  });

  await t.test('a file that cannot be read is moved aside', () => {
    const dir = newDir();
    fs.writeFileSync(file(dir), '{"savedRooms": [');
    const store = new app.Store(dir, vault);
    assert.equal(fs.readFileSync(store.setAside, 'utf8'), '{"savedRooms": [');
    assert.deepEqual(store.data.rooms, []);
    store.save();
    assert.equal(new app.Store(dir, vault).setAside, null);
    assert.equal(fs.readFileSync(store.setAside, 'utf8'), '{"savedRooms": [');
  });

  await t.test('one damaged room does not take the others with it', () => {
    const dir = newDir();
    fs.writeFileSync(file(dir), JSON.stringify({ ...old, savedRooms: [...old.savedRooms, { roomCode: 5 }] }));
    const store = new app.Store(dir, vault);
    assert.equal(store.data.rooms.length, 2);
    assert.equal(JSON.parse(fs.readFileSync(store.setAside, 'utf8')).savedRooms.length, 3);
  });
});

test('connecting an editor', async (t) => {
  const seat = { hubUrl: 'http://127.0.0.1:3847', roomCode: 'MSH-AAA-111', agentId: 'claude-sara-editor', agentToken: 'seat-token', name: 'Claude (Sara)', owner: 'Sara' };
  const bridges = newDir('bridges');
  write(bridges, 'claude-skill.md', 'skill');
  write(bridges, 'antigravity-plugin-template/plugin.json', '{}');
  write(bridges, 'antigravity-plugin-template/mcp_config.json', '{}');

  await t.test('a broken file stops it and nothing is written', async () => {
    for (const broken of ['.mcp.json', path.join('.claude', 'settings.local.json')]) {
      const dir = newDir();
      write(dir, broken, '{ "mine": 1, }');
      await assert.rejects(app.connectClaude(dir, bridges, null, seat), (err) => err.message.includes(path.join(dir, broken)));
      assert.equal(read(dir, broken), '{ "mine": 1, }');
      assert.deepEqual(fs.readdirSync(dir), [broken.split(path.sep)[0]]);
    }
    const home = newDir();
    write(home, '.gemini/config/plugins/meshdev/mcp_config.json', 'not json');
    assert.throws(() => app.connectAntigravity(home, bridges, 'node', seat), /mcp_config\.json/);
    assert.equal(read(home, '.gemini/config/plugins/meshdev/mcp_config.json'), 'not json');
  });

  await t.test("the user's entries stay and the room is registered once", async () => {
    const dir = newRepo();
    write(dir, '.mcp.json', JSON.stringify({ extra: 1, mcpServers: { mine: { command: 'x' }, meshdev: {}, 'meshdev-channel': {} } }));
    write(dir, '.claude/settings.local.json', JSON.stringify({
      permissions: { allow: ['Bash(ls)'] },
      env: { MINE: '1', MESHDEV_TOKEN: 'old' },
      hooks: { PreToolUse: [{ hooks: [{ command: 'mine' }] }, { hooks: [{ command: 'node "C:/x/claude-lock-hook.mjs"' }] }] },
    }));
    await app.connectClaude(dir, bridges, 'C:/node.exe', seat);
    const mcp = JSON.parse(read(dir, '.mcp.json'));
    assert.deepEqual(Object.keys(mcp.mcpServers), ['mine', 'meshdev']);
    assert.equal(mcp.extra, 1);
    assert.equal(mcp.mcpServers.meshdev.env.MESHDEV_AGENT_TOKEN, 'seat-token');
    assert.deepEqual(JSON.parse(read(dir, '.claude/settings.local.json')), {
      permissions: { allow: ['Bash(ls)'] },
      env: { MINE: '1' },
      hooks: { PreToolUse: [{ hooks: [{ command: 'mine' }] }] },
    });
    assert.equal(git(dir, 'check-ignore', '.mcp.json').trim(), '.mcp.json');
    await app.connectClaude(dir, bridges, null, seat);
    assert.equal(JSON.parse(read(dir, '.mcp.json')).mcpServers.meshdev.type, 'http');
    assert.equal(read(dir, '.git/info/exclude').match(/\.mcp\.json/g).length, 1);
  });

  await t.test('Antigravity: only the meshdev plugin folder is written', () => {
    const home = newDir();
    write(home, '.gemini/config/config.json', '{"mine":true}');
    app.connectAntigravity(home, bridges, 'C:/node.exe', seat);
    assert.equal(read(home, '.gemini/config/config.json'), '{"mine":true}');
    const config = JSON.parse(read(home, '.gemini/config/plugins/meshdev/mcp_config.json'));
    assert.equal(config.mcpServers['meshdev-bridge'].env.MESHDEV_ROOM, 'MSH-AAA-111');
  });
});

test('agent ids and names', () => {
  assert.equal(app.agentIdFor('Sara', 'claude-code', []), 'claude-sara');
  assert.equal(app.agentIdFor('سارة', 'antigravity', []), 'agy-sara');
  assert.equal(app.agentIdFor('مُحَمَّد الأحمد', 'claude-code', []), 'claude-mhmd-alahmd');
  assert.equal(app.agentIdFor('José', 'claude-code', []), 'claude-jose');
  assert.equal(app.agentIdFor('😀', 'claude-code', []), 'claude');
  assert.equal(app.agentIdFor('Sara', 'claude-code', ['claude-sara', 'CLAUDE-SARA-2']), 'claude-sara-3');
  assert.match(app.agentIdFor('x'.repeat(64), 'antigravity', []), /^agy-x{24}$/);
  assert.equal(app.agentNameFor('سارة', 'claude-code', []), 'Claude');
  assert.equal(app.agentNameFor('سارة', 'claude-code', ['Claude']), 'Claude (سارة)');
  assert.equal(app.agentNameFor('سارة', 'claude-code', ['Claude', 'Claude (سارة)']), 'Claude (سارة) 2');
});

test('finding the CLIs', () => {
  const home = newDir('home');
  const at = { home, localAppData: path.join(home, 'local'), appData: path.join(home, 'roaming'), programFiles: [], path: [path.join(home, 'on-path')] };
  const inExtension = (version) => `.vscode/extensions/anthropic.claude-code-${version}-win32-x64/resources/native-binary/claude.exe`;
  assert.equal(app.search('claude', at), null);
  for (const version of ['2.1.99', '2.1.100', '2.0.300']) write(home, inExtension(version), '');
  assert.equal(app.search('claude', at).file, path.join(home, inExtension('2.1.100')));

  write(home, 'on-path/node.exe', '');
  write(home, 'roaming/npm/node_modules/claude/cli.js', '');
  write(home, 'roaming/npm/claude.cmd', 'IF EXIST "%dp0%\\node.exe" (\r\n"%_prog%"  "%dp0%\\node_modules\\claude\\cli.js" %*');
  assert.deepEqual(app.search('claude', at), {
    file: path.join(home, 'on-path', 'node.exe'),
    args: [path.join(home, 'roaming', 'npm', 'node_modules', 'claude', 'cli.js')],
  });

  write(home, 'local/Microsoft/WinGet/Packages/Google.AntigravityCLI_Source_8wekyb/agy.exe', '');
  assert.match(app.search('agy', at).file, /AntigravityCLI/);

  write(home, '.local/bin/claude.exe', '');
  assert.equal(app.search('claude', at).file, path.join(home, '.local', 'bin', 'claude.exe'));
});

test('attached files', async () => {
  const project = newDir('project');
  write(project, 'src/logo.png', 'x');
  assert.equal(await app.attachFile(project, { name: 'logo.png', path: path.join(project, 'src', 'logo.png') }), 'src/logo.png');

  const outside = path.join(newDir('other'), 'شعار جديد.png');
  fs.writeFileSync(outside, 'picture');
  const copied = await app.attachFile(project, { name: path.basename(outside), path: outside });
  assert.match(copied, /^\.meshdev\/attachments\/\d+-شعار-جديد\.png$/);
  assert.equal(read(project, copied), 'picture');
  assert.equal(read(project, '.meshdev/.gitignore'), '*\n');

  const pasted = await app.attachFile(project, { name: '../../evil:name.png', data: new TextEncoder().encode('p') });
  assert.match(pasted, /^\.meshdev\/attachments\/\d+-[^/]*name\.png$/);
  await assert.rejects(app.attachFile(project, { name: 'dir', path: path.dirname(outside) }), /not folders/);
  await assert.rejects(app.attachFile(project, { name: 'big', data: new Uint8Array(31 * 1024 * 1024) }), /30 MB/);
});

test('turning on change tracking', async () => {
  const project = newDir('plain');
  write(project, 'node_modules/big/index.js', '');
  write(project, '.env', 'KEY=1');
  write(project, 'app.js', 'one\n');
  assert.equal((await app.getGitStatus(project)).isRepo, false);
  assert.equal((await app.initRepo(project)).ok, true);
  assert.deepEqual((await app.getWorkingDiff(project)).files.map((f) => f.path), ['app.js']);
  await app.takeSnapshot(project, 'before');
  write(project, 'app.js', 'two\n');
  await app.restoreSnapshot(project, (await app.listSnapshots(project))[0].id);
  assert.equal(read(project, 'app.js'), 'one\n');
  assert.equal(has(project, '.gitignore'), false);
  for (const tooMuch of [os.homedir(), path.dirname(os.homedir()), path.parse(os.homedir()).root]) {
    assert.equal((await app.initRepo(tooMuch)).ok, false, tooMuch);
  }
});

test('looking for a newer version', async () => {
  const release = (tag_name, html_url = 'https://github.com/ds1s1s1/meshdev/releases/tag/x') => async () => ({ ok: true, json: async () => ({ tag_name, html_url }) });
  assert.match((await app.newestRelease('0.3.0', release('v0.10.0'))).url, /^https:/);
  assert.equal((await app.newestRelease('0.3.0', release('v0.3.0'))).url, undefined);
  assert.equal((await app.newestRelease('0.3.0', release('v0.2.9'))).url, undefined);
  assert.equal((await app.newestRelease('0.3.0', release('v9.0.0', 'https://example.com/'))).url, undefined);
  assert.equal((await app.newestRelease('0.3.0', async () => ({ ok: false }))).ok, false);
});

test('starting a program through cmd.exe', { skip: process.platform !== 'win32' }, () => {
  const dir = path.join(newDir('home'), 'محمد علي (1)');
  write(dir, 'agy.cmd', '@echo off\r\nset /p line=\r\necho %~1 %line%\r\nexit /b 3');
  const { file, args } = app.startThroughCmd({ file: path.join(dir, 'agy.cmd'), args: [] });
  const run = spawnSync(file, [...args, 'acp'], { input: 'hello\n', encoding: 'utf8', windowsHide: true });
  assert.equal(run.stdout.trim(), 'acp hello');
  assert.equal(run.status, 3);

  const unsafe = { file: 'C:\\R&D\\agy.exe', args: [] };
  assert.equal(app.startThroughCmd(unsafe), unsafe);
});

test('ports', async (t) => {
  await t.test('a taken port is replaced by a free one', async () => {
    const other = net.createServer();
    await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
    const { port } = other.address();
    const picked = await app.pickPort(port);
    assert.notEqual(picked, port);
    await new Promise((resolve) => other.close(resolve));
    assert.equal(await app.pickPort(port), port);
  });

  await t.test('a door hands the real connection to the hub', async () => {
    const hub = http.createServer((req, res) => res.end(req.socket.localAddress));
    await new Promise((resolve) => hub.listen(0, '127.0.0.1', resolve));
    const { port } = hub.address();
    const door = await app.openDoor(hub, port, '127.0.0.2');
    const res = await fetch(`http://127.0.0.2:${port}`, { headers: { connection: 'close' } });
    assert.equal(await res.text(), '127.0.0.2');
    door.close();
    hub.close();
  });
});

test('rooms', async (t) => {
  const data = newDir('data');
  const project = newRepo();
  const open = () => {
    const events = [];
    const store = new app.Store(data, null);
    const rooms = new app.Rooms(store, { data, webUi: data, bridges: () => data }, (event, payload) => events.push([event, payload]));
    return { store, rooms, events };
  };
  const { specs } = app.AgentManager;
  let room;

  await t.test('creating a room starts its agents, also when the port is taken', async () => {
    const other = net.createServer();
    await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
    const { store, rooms, events } = open();
    store.data.port = other.address().port;

    room = await rooms.create({
      projectDir: project,
      ownerName: 'سارة',
      agents: [{ runtime: 'claude-code' }, { runtime: 'antigravity', access: 'read' }, { runtime: 'claude-code' }],
    });
    assert.notEqual(new URL(room.hubUrl).port, String(other.address().port));
    assert.equal(store.data.port, Number(new URL(room.hubUrl).port));
    assert.equal(room.roomName, path.basename(project));
    assert.deepEqual(room.agents.map((a) => [a.agentId, a.name]), [
      ['claude-sara', 'Claude'],
      ['agy-sara', 'Antigravity'],
      ['claude-sara-2', 'Claude (سارة)'],
    ]);
    assert.ok(!('sealedToken' in room.agents[0]));
    assert.deepEqual(specs.map((s) => [s.agentId, s.owner, s.joinToken === room.token, s.agentToken]), [
      ['claude-sara', 'سارة', true, undefined],
      ['agy-sara', 'سارة', true, undefined],
      ['claude-sara-2', 'سارة', true, undefined],
    ]);
    assert.equal(specs[1].beforeTurn, undefined);
    write(project, 'a.txt', 'one\n');
    await specs[0].beforeTurn();
    assert.equal((await app.listSnapshots(project))[0].label, 'Before Claude replied');

    const snap = await (await fetch(`${room.hubUrl}/api/rooms/${room.roomCode}`, { headers: { Authorization: `Bearer ${room.token}` } })).json();
    assert.equal(snap.room.turnBudget, 40);
    assert.equal(events.filter(([name]) => name === 'agentState').length, 3);

    await rooms.agents.stop('claude-sara-2');
    await rooms.close();
    other.close();
  });

  await t.test('after a restart the same token, address, agents and conversations come back', async () => {
    specs.length = 0;
    const { rooms } = open();
    const again = await rooms.open(room.roomCode);
    assert.equal(again.token, room.token);
    assert.equal(again.hubUrl, room.hubUrl);
    assert.deepEqual(specs.map((s) => [s.agentId, s.agentToken, s.sessionId]), [
      ['claude-sara', 'token-of-claude-sara', 'session-1'],
      ['agy-sara', 'token-of-agy-sara', 'session-1'],
    ]);
    // Opening it again, as a reload of the page does, must not start them twice.
    await rooms.open(room.roomCode);
    assert.equal(specs.length, 2);

    assert.equal((await rooms.agents.update('claude-sara', { access: 'read', name: 'Sam' })).name, 'Sam');
    assert.equal(specs.at(-1).access, 'read');
    await rooms.agents.remove('agy-sara');
    assert.deepEqual(rooms.list()[0].agents.map((a) => a.agentId), ['claude-sara', 'claude-sara-2']);
    await rooms.close();
  });

  await t.test('a renewed invite is a different one, and a forgotten room is really gone', async () => {
    const { rooms } = open();
    const extra = await rooms.create({ projectDir: project, ownerName: 'سارة', agents: [] });
    const [before, after] = [await rooms.invite(), await rooms.renewInvite()];
    assert.notEqual(before.code, after.code);
    await rooms.forget(extra.roomCode);
    assert.equal(rooms.list().some((r) => r.roomCode === extra.roomCode), false);
    const res = await fetch(`${extra.hubUrl}/api/rooms/${extra.roomCode}`, { headers: { Authorization: `Bearer ${extra.token}` } });
    assert.equal(res.status, 401);
    assert.ok(rooms.list().some((r) => r.roomCode === room.roomCode));
    await rooms.close();
  });

  await t.test('a guest with a saved room gets a plain message when the host is off', async () => {
    const { store, rooms } = open();
    store.data.rooms.push({ ...structuredClone(store.data.rooms[0]), roomCode: 'MSH-OFF-000', isHost: false, hubUrl: 'http://127.0.0.1:9' });
    await assert.rejects(rooms.open('MSH-OFF-000'), /could not be reached/);
    await assert.rejects(rooms.join({ invite: 'MESH1:abc', projectDir: project, ownerName: '', agents: [] }), /invite code is incomplete/);
    await rooms.close();
  });
});
