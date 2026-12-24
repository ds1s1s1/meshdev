import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'meshdev files ملفات '));
process.env.USERPROFILE = process.env.HOME = path.join(root, 'home');
const userData = path.join(root, 'userData');
fs.mkdirSync(userData);

// store.ts talks to Electron for the folder and for encryption; both are replaced here.
globalThis.fakeElectron = {
  app: { getPath: () => userData },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from([...text].reverse().join('')),
    decryptString: (buf) => [...buf.toString()].reverse().join(''),
  },
};
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === 'electron'
      ? { url: 'data:text/javascript,export const { app, safeStorage } = globalThis.fakeElectron;', shortCircuit: true }
      : next(specifier, context),
});

const { findOnPath, findTunnelUrl, installGitGuard, setupAntigravityPlugin, setupClaudeProject } = await import(
  '../packages/desktop/src/system.ts'
);
const { loadConfig, saveConfig } = await import('../packages/desktop/src/store.ts');

after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

// Stand-ins for the bundled bridge scripts.
const bridgesDir = path.join(root, 'bridges');
fs.mkdirSync(path.join(bridgesDir, 'antigravity-plugin-template'), { recursive: true });
for (const f of ['claude-channel.mjs', 'claude-lock-hook.mjs', 'git-pre-commit-guard.mjs', 'claude-skill.md']) {
  fs.writeFileSync(path.join(bridgesDir, f), '');
}
fs.writeFileSync(path.join(bridgesDir, 'antigravity-plugin-template', 'mcp_config.json'), '{}');
fs.writeFileSync(path.join(bridgesDir, 'antigravity-plugin-template', 'hooks.json'), '{"run":"__MESHDEV_AGY_BRIDGE_DIST__"}');

let counter = 0;
const newProject = () => {
  const dir = path.join(root, `project ${++counter}`);
  fs.mkdirSync(dir);
  return dir;
};
const setup = (projectDir, extra = {}) =>
  setupClaudeProject({
    projectDir,
    hubUrl: 'http://127.0.0.1:18200/',
    roomCode: 'msh-abc',
    token: 'room-secret',
    agentToken: 'seat-token',
    agentId: 'claude-1',
    owner: 'سارة',
    bridgesDir,
    hasNode: true,
    ...extra,
  });
const readJson = (...parts) => JSON.parse(fs.readFileSync(path.join(...parts), 'utf8'));

test('project setup keeps the servers, hooks and settings that were already there', () => {
  const dir = newProject();
  fs.mkdirSync(path.join(dir, '.claude'));
  fs.writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { mine: { command: 'x' } }, other: 1 }));
  fs.writeFileSync(
    path.join(dir, '.claude', 'settings.local.json'),
    JSON.stringify({ permissions: { allow: ['Bash(ls)'] }, hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [] }] } })
  );
  setup(dir);
  setup(dir);
  const mcp = readJson(dir, '.mcp.json');
  assert.deepEqual(Object.keys(mcp.mcpServers), ['mine', 'meshdev', 'meshdev-channel']);
  assert.equal(mcp.other, 1);
  assert.equal(mcp.mcpServers.meshdev.url, 'http://127.0.0.1:18200/mcp');
  assert.equal(mcp.mcpServers.meshdev.headers.Authorization, 'Bearer seat-token');
  const settings = readJson(dir, '.claude', 'settings.local.json');
  assert.deepEqual(settings.permissions.allow, ['Bash(ls)']);
  assert.equal(settings.hooks.PreToolUse.length, 2, 'running the setup twice must not add the hook twice');
  assert.equal(settings.env.MESHDEV_AGENT_ID, 'claude-1');
});

test('project setup reads settings files saved with a byte order mark', () => {
  const dir = newProject();
  fs.writeFileSync(path.join(dir, '.mcp.json'), '\uFEFF' + JSON.stringify({ mcpServers: { mine: { command: 'x' } } }));
  setup(dir);
  assert.ok(readJson(dir, '.mcp.json').mcpServers.mine);
});

test('project setup refuses to overwrite a settings file it cannot read', () => {
  for (const rel of ['.mcp.json', '.claude/settings.local.json']) {
    const dir = newProject();
    fs.mkdirSync(path.join(dir, '.claude'));
    const broken = '{ "mcpServers": { "mine": {} }, }';
    fs.writeFileSync(path.join(dir, rel), broken);
    assert.throws(() => setup(dir), /not valid JSON/);
    assert.equal(fs.readFileSync(path.join(dir, rel), 'utf8'), broken);
  }
});

test('without Node.js only the HTTP connection is written', () => {
  const dir = newProject();
  setup(dir, { hasNode: false, agentToken: undefined });
  const mcp = readJson(dir, '.mcp.json');
  assert.deepEqual(Object.keys(mcp.mcpServers), ['meshdev']);
  assert.equal(mcp.mcpServers.meshdev.headers.Authorization, 'Bearer room-secret');
  assert.equal(fs.existsSync(path.join(dir, '.claude', 'settings.local.json')), false);
});

test('files with room tokens are hidden from git after the setup', () => {
  const dir = newProject();
  execFileSync('git', ['init', '-q'], { cwd: dir });
  setup(dir);
  setup(dir);
  const seen = execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: dir, encoding: 'utf8' });
  assert.doesNotMatch(seen, /\.mcp\.json|settings\.local\.json/);
  assert.match(seen, /SKILL\.md/);
  const exclude = fs.readFileSync(path.join(dir, '.git', 'info', 'exclude'), 'utf8');
  assert.equal(exclude.match(/\.mcp\.json/g).length, 1);
});

test('the git guard is added once and keeps an existing hook', () => {
  const dir = newProject();
  assert.equal(installGitGuard(dir, bridgesDir).status, 'skipped');
  const hooks = path.join(dir, '.git', 'hooks');
  fs.mkdirSync(hooks, { recursive: true });
  fs.writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\necho mine\n');
  assert.equal(installGitGuard(dir, bridgesDir).status, 'updated');
  assert.equal(installGitGuard(dir, bridgesDir).status, 'skipped');
  const text = fs.readFileSync(path.join(hooks, 'pre-commit'), 'utf8');
  assert.match(text, /^#!\/bin\/sh\necho mine\n/);
  assert.equal(text.match(/git-pre-commit-guard\.mjs/g).length, 1);
});

test('the Antigravity plugin is written only inside its own folder', () => {
  setupAntigravityPlugin({ hubUrl: 'http://127.0.0.1:18200', roomCode: 'MSH-1', token: 'room-secret', agentId: 'agy-1', owner: 'x', bridgesDir });
  const plugins = path.join(root, 'home', '.gemini', 'config', 'plugins');
  assert.deepEqual(fs.readdirSync(path.join(root, 'home', '.gemini', 'config')), ['plugins']);
  assert.deepEqual(fs.readdirSync(plugins), ['meshdev']);
  assert.equal(readJson(plugins, 'meshdev', 'mcp_config.json').mcpServers['meshdev-bridge'].env.MESHDEV_ROOM, 'MSH-1');
  assert.match(readJson(plugins, 'meshdev', 'hooks.json').run, /antigravity-bridge\.mjs$/);
});

test('programs are found in PATH folders with Arabic names, spaces and quotes', () => {
  const dir = path.join(root, 'أدوات البرمجة');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'tool.cmd'), '');
  fs.writeFileSync(path.join(dir, 'tool.exe'), '');
  const old = process.env.PATH;
  process.env.PATH = [`"${dir}"`, 'relative', '', path.join(root, 'missing')].join(path.delimiter);
  try {
    assert.deepEqual(findOnPath('tool'), [path.join(dir, 'tool.exe'), path.join(dir, 'tool.cmd')]);
    assert.deepEqual(findOnPath('nothing'), []);
  } finally {
    process.env.PATH = old;
  }
});

test('only a real tunnel address is taken from the cloudflared output', () => {
  assert.equal(findTunnelUrl('INF |  https://red-blue-sky-1.trycloudflare.com  |'), 'https://red-blue-sky-1.trycloudflare.com');
  assert.equal(findTunnelUrl('failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": no such host'), null);
  assert.equal(findTunnelUrl('INF Requesting new quick Tunnel on trycloudflare.com...'), null);
});

test('settings are saved with encrypted tokens and read back unchanged', () => {
  saveConfig({ role: 'host', hubUrl: 'http://127.0.0.1:18200', roomCode: 'MSH-1', token: 'سر-token', operatorToken: 'op-token', lang: 'en' });
  const raw = fs.readFileSync(path.join(userData, 'meshdev-desktop.json'), 'utf8');
  assert.doesNotMatch(raw, /سر-token|op-token/);
  const cfg = loadConfig();
  assert.deepEqual([cfg.token, cfg.operatorToken, cfg.lang], ['سر-token', 'op-token', 'en']);
  assert.equal(cfg.savedRooms[0].roomCode, 'MSH-1');
  assert.equal(cfg.savedRooms[0].token, 'سر-token');
});

test('a saved room remembers the seat that its token belongs to', () => {
  saveConfig({ role: 'guest', hubUrl: 'http://127.0.0.1:18200', roomCode: 'MSH-2', token: 'join', agentToken: 'seat', agentId: 'claude-omar' });
  const room = loadConfig().savedRooms.find((r) => r.roomCode === 'MSH-2');
  assert.equal(room.agentId, 'claude-omar');
  assert.equal(room.agentToken, 'seat');
});

test('a damaged settings file is kept as a copy before new settings replace it', () => {
  const file = path.join(userData, 'meshdev-desktop.json');
  const damaged = fs.readFileSync(file, 'utf8').slice(0, 200);
  fs.writeFileSync(file, damaged);
  assert.equal(loadConfig().roomCode, '');
  saveConfig({ lang: 'ar' });
  assert.equal(readJson(file).lang, 'ar');
  assert.equal(fs.readFileSync(`${file}.damaged`, 'utf8'), damaged);
});

test('settings from an older version without the newer fields still load', () => {
  fs.writeFileSync(path.join(userData, 'meshdev-desktop.json'), JSON.stringify({ role: 'guest', roomCode: 'MSH-OLD', token: 'plain-token' }));
  const cfg = loadConfig();
  assert.equal(cfg.roomCode, 'MSH-OLD');
  assert.equal(cfg.token, 'plain-token');
  assert.ok(Array.isArray(cfg.customPrompts) && Array.isArray(cfg.savedRooms));
});
