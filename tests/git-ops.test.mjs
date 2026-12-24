import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import {
  commitAndPush,
  createSafetyCheckpoint,
  createTaskBranch,
  getBranchDiff,
  getGitStatus,
  mergeBranchSafe,
  rollbackLastCheckpoint,
} from '../packages/desktop/src/git-ops.ts';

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
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');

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

test('git status lists Arabic file names as readable text', async () => {
  const dir = newRepo();
  write(dir, 'ملف.txt', 'x');
  const st = await getGitStatus(dir);
  assert.equal(st.isRepo, true);
  assert.equal(st.branch, 'main');
  assert.equal(st.dirtyCount, 1);
  assert.match(st.changedFiles[0], /ملف\.txt/);
});

test('git status on a normal folder reports that it is not a repository', async () => {
  const dir = path.join(root, 'plain folder');
  fs.mkdirSync(dir);
  assert.equal((await getGitStatus(dir)).isRepo, false);
  assert.equal((await getGitStatus(path.join(root, 'missing'))).isRepo, false);
});

test('opening an existing task branch again keeps the commits already on it', async () => {
  const dir = newRepo();
  const first = await createTaskBranch(dir, 'Sara', 'T-1');
  assert.deepEqual(first, { ok: true, branch: 'ai/sara/t-1' });
  write(dir, 'work.txt', 'done');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'task work');
  const workSha = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'checkout', '-q', 'main');

  const again = await createTaskBranch(dir, 'Sara', 'T-1');
  assert.equal(again.ok, true, again.error);
  assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'ai/sara/t-1');
  assert.equal(git(dir, 'rev-parse', 'HEAD'), workSha);
});

test('a task branch can be created before the first commit', async () => {
  const dir = newRepo({ commit: false });
  const res = await createTaskBranch(dir, 'Sara', 'T-1');
  assert.equal(res.ok, true, res.error);
  assert.equal(git(dir, 'symbolic-ref', '--short', 'HEAD'), 'ai/sara/t-1');
});

test('secret files are never committed, also in a repository without commits', async () => {
  const secrets = ['.mcp.json', '.claude/settings.local.json', '.env', 'api/.env.local', 'cert[1].pem', 'مفتاح.key'];
  for (const commit of [false, true]) {
    const dir = newRepo({ commit });
    for (const rel of secrets) write(dir, rel, 'secret');
    write(dir, 'ok.txt', 'fine');
    const res = await commitAndPush(dir, 'task');
    assert.equal(res.ok, true, res.error);
    const files = git(dir, '-c', 'core.quotepath=false', 'ls-tree', '-r', '--name-only', 'HEAD').split('\n');
    assert.ok(files.includes('ok.txt'));
    assert.deepEqual(files.filter((f) => secrets.includes(f)), [], `commit=${commit}`);
    for (const rel of secrets) assert.equal(read(dir, rel), 'secret', 'the file itself must stay on disk');
  }
});

test('commit and push sends the current branch to origin', async () => {
  const dir = newRepo();
  const remote = path.join(root, 'remote 1.git');
  git(root, 'init', '-q', '--bare', remote);
  git(dir, 'remote', 'add', 'origin', remote);
  await createTaskBranch(dir, 'Omar', 'T-2');
  write(dir, 'new.txt', 'x');
  const res = await commitAndPush(dir, 'رسالة عربية');
  assert.equal(res.ok, true, res.error);
  assert.equal(res.pushed, true);
  assert.equal(git(remote, 'rev-parse', 'ai/omar/t-2'), res.commitSha);
  assert.equal(git(dir, 'log', '-1', '--format=%s'), 'رسالة عربية');
});

test('a teammate branch that exists only on origin can be compared and merged', async () => {
  const dir = newRepo();
  const remote = path.join(root, 'remote 2.git');
  git(root, 'init', '-q', '--bare', remote);
  git(dir, 'remote', 'add', 'origin', remote);
  git(dir, 'push', '-q', 'origin', 'main');
  const mate = path.join(root, 'mate');
  git(root, 'clone', '-q', '-b', 'main', remote, mate);
  git(mate, 'checkout', '-q', '-b', 'ai/mate/t-3');
  write(mate, 'mate.txt', 'hello\n');
  git(mate, 'add', '-A');
  git(mate, 'commit', '-qm', 'mate work');
  git(mate, 'push', '-q', 'origin', 'ai/mate/t-3');
  git(dir, 'fetch', '-q', 'origin');

  const diff = await getBranchDiff(dir, 'ai/mate/t-3');
  assert.deepEqual(diff.files.map((f) => [f.path, f.added, f.removed]), [['mate.txt', 1, 0]]);

  const before = git(dir, 'rev-parse', 'HEAD');
  const dry = await mergeBranchSafe(dir, 'ai/mate/t-3', true);
  assert.equal(dry.ok, true, dry.output);
  assert.equal(git(dir, 'rev-parse', 'HEAD'), before, 'a dry run must not merge');
  assert.equal(git(dir, 'status', '--porcelain'), '');

  const res = await mergeBranchSafe(dir, 'ai/mate/t-3');
  assert.equal(res.ok, true, res.output);
  assert.equal(read(dir, 'mate.txt').trim(), 'hello');
});

test('a dry run on a conflicting branch reports it and leaves the folder untouched', async () => {
  const dir = newRepo();
  git(dir, 'checkout', '-q', '-b', 'other');
  write(dir, 'app.txt', 'theirs\n');
  git(dir, 'commit', '-qam', 'theirs');
  git(dir, 'checkout', '-q', 'main');
  write(dir, 'app.txt', 'ours\n');
  git(dir, 'commit', '-qam', 'ours');
  const dry = await mergeBranchSafe(dir, 'other', true);
  assert.equal(dry.ok, false);
  assert.match(dry.output, /CONFLICT/);
  assert.equal(git(dir, 'status', '--porcelain'), '');
  assert.equal(read(dir, 'app.txt').trim(), 'ours');
});

test('branch names that look like options or ranges are refused', async () => {
  const dir = newRepo();
  for (const bad of ['--output=x', 'a..b', 'HEAD@{1}', '', 'a b', 'x;calc']) {
    assert.equal((await mergeBranchSafe(dir, bad)).ok, false, bad);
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

test('a checkpoint keeps the edits in place and rollback restores them after an agent changed the same file', async () => {
  const dir = newRepo();
  write(dir, 'app.txt', 'my edit\n');
  write(dir, 'جديد.txt', 'my new file');
  const cp = await createSafetyCheckpoint(dir, 'agent');
  assert.equal(cp.ok, true, cp.note);
  assert.equal(read(dir, 'app.txt').trim(), 'my edit');
  assert.equal(read(dir, 'جديد.txt'), 'my new file');

  write(dir, 'app.txt', 'agent broke this\n');
  write(dir, 'جديد.txt', 'agent broke this too');
  write(dir, 'agent-only.txt', 'agent file');
  const back = await rollbackLastCheckpoint(dir);
  assert.equal(back.ok, true, back.note);
  assert.equal(read(dir, 'app.txt').trim(), 'my edit');
  assert.equal(read(dir, 'جديد.txt'), 'my new file');

  // The agent's version is not thrown away: it stays in the stash list.
  const saved = git(dir, 'stash', 'list', '--format=%H %gs').split('\n').find((l) => l.includes('meshdev-before-rollback'));
  assert.ok(saved, 'the state before the rollback must be kept');
  assert.equal(git(dir, 'show', `${saved.split(' ')[0]}:app.txt`), 'agent broke this');

  const again = await rollbackLastCheckpoint(dir);
  assert.equal(again.ok, true, again.note);
  assert.equal(read(dir, 'app.txt').trim(), 'my edit');
});

test('rollback without a checkpoint changes nothing', async () => {
  const dir = newRepo();
  write(dir, 'app.txt', 'dirty\n');
  const res = await rollbackLastCheckpoint(dir);
  assert.equal(res.ok, false);
  assert.equal(read(dir, 'app.txt').trim(), 'dirty');
  assert.equal(git(dir, 'stash', 'list'), '');
});

test('a checkpoint loses no edits when a file is open in another program', { skip: !isWindows }, async () => {
  const dir = newRepo();
  write(dir, 'app.txt', 'my edit\n');
  write(dir, 'a-new.txt', 'my new file');
  write(dir, 'locked.db', 'locked');
  // Share mode "Read": git can read the file but cannot delete or replace it.
  const holder = spawn(path.join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'), [
    '-NoProfile',
    '-Command',
    `$f=[IO.File]::Open('${path.join(dir, 'locked.db')}','Open','Read','Read'); 'ready'; [Console]::In.ReadLine() | Out-Null; $f.Close()`,
  ], { windowsHide: true });
  try {
    await new Promise((resolve, reject) => {
      holder.stdout.once('data', resolve);
      holder.once('exit', () => reject(new Error('lock helper stopped')));
    });
    const cp = await createSafetyCheckpoint(dir, 'agent');
    assert.equal(cp.ok, true, cp.note);
    assert.equal(git(dir, 'show', 'stash@{0}:a-new.txt'), 'my new file');
    assert.equal(read(dir, 'app.txt').trim(), 'my edit');
    assert.equal(read(dir, 'a-new.txt'), 'my new file');
    assert.equal(read(dir, 'locked.db'), 'locked');
  } finally {
    holder.stdin.end('\n');
    await new Promise((resolve) => (holder.exitCode === null ? holder.once('exit', resolve) : resolve()));
  }
});

test('a git.exe inside the project folder is never started', { skip: !isWindows }, async () => {
  const dir = newRepo();
  fs.copyFileSync(path.join(process.env.SystemRoot || 'C:/Windows', 'System32/hostname.exe'), path.join(dir, 'git.exe'));
  const st = await getGitStatus(dir);
  assert.equal(st.isRepo, true);
  assert.equal(st.branch, 'main');
});
