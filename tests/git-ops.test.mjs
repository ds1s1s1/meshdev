import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { getBranchDiff, getGitStatus, mergeBranch } from '../packages/desktop/src/git-ops.ts';

const guardScript = fileURLToPath(new URL('../scripts/git-pre-commit-guard.mjs', import.meta.url));
const isWindows = process.platform === 'win32';
// Spaces and Arabic letters on purpose: many users keep projects in folders like this.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'meshdev git مشروع '));

const emptyConfig = path.join(root, 'gitconfig');
fs.writeFileSync(emptyConfig, '[user]\n\tname = Test\n\temail = test@example.invalid\n[init]\n\tdefaultBranch = main\n');
process.env.GIT_CONFIG_GLOBAL = emptyConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';

after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (dir, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};

let counter = 0;
function newRepo({ commit = true } = {}) {
  const dir = path.join(root, `repo ${++counter}`);
  fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  if (commit) {
    write(dir, 'app.txt', 'one\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'first');
  }
  return dir;
}

test('branch names that look like options or ranges are refused', async () => {
  const dir = newRepo();
  for (const bad of ['--output=x', 'a..b', 'HEAD@{1}', '', 'a b', 'x;calc']) {
    assert.equal((await mergeBranch(dir, bad)).ok, false, bad);
    assert.equal((await getBranchDiff(dir, bad)).ok, false, bad);
  }
  assert.equal((await getBranchDiff(dir, 'does-not-exist')).ok, false);
});

test('a branch without a shared history gives an error, not an empty diff', async () => {
  const dir = newRepo();
  git(dir, 'checkout', '-q', '--orphan', 'island');
  git(dir, 'commit', '-qm', 'island');
  git(dir, 'checkout', '-q', 'main');
  const res = await getBranchDiff(dir, 'island');
  assert.equal(res.ok, false);
  assert.ok(res.error);
});

test('a git.exe inside the project folder is never started', { skip: !isWindows }, async () => {
  const dir = newRepo();
  fs.copyFileSync(path.join(process.env.SystemRoot || 'C:/Windows', 'System32/hostname.exe'), path.join(dir, 'git.exe'));
  const st = await getGitStatus(dir);
  assert.equal(st.isRepo, true);
  assert.equal(st.branch, 'main');
});

test('the commit guard does not start a git.exe from the project folder either', { skip: !isWindows }, async (t) => {
  const dir = newRepo();
  write(dir, 'staged.txt', 'x');
  git(dir, 'add', 'staged.txt');
  // Only now, or the line above would start it where Windows looks in the current folder first.
  fs.copyFileSync(path.join(process.env.SystemRoot || 'C:/Windows', 'System32/hostname.exe'), path.join(dir, 'git.exe'));
  let asked = null;
  const hub = http.createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    asked = JSON.parse(body).paths;
    res.end('{"allowed":true,"conflicts":[]}');
  });
  await new Promise((resolve) => hub.listen(0, '127.0.0.1', resolve));
  t.after(() => hub.close());
  const env = { ...process.env, MESHDEV_HUB_URL: `http://127.0.0.1:${hub.address().port}`, MESHDEV_ROOM: 'MSH-AAA-111', MESHDEV_TOKEN: 'x' };
  // Node's own variables are case-insensitive on Windows, a plain copy is not.
  for (const key of Object.keys(env)) if (/^(NoDefaultCurrentDirectoryInExePath|MESHDEV_BYPASS_GUARD)$/i.test(key)) delete env[key];
  const guard = spawn(process.execPath, [guardScript], { cwd: dir, env, stdio: 'ignore', windowsHide: true });
  await new Promise((resolve) => guard.once('exit', resolve));
  // Only the real git can name the staged file.
  assert.deepEqual(asked, ['staged.txt']);
});
