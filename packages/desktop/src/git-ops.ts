import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FileDiff, GitDiff, GitStatus, Result, Snapshot } from './api.js';
import { say } from './messages.js';
import { findTool } from './tools.js';

const NETWORK_TIMEOUT = 120_000;
const KEEP_SNAPSHOTS = 30;
/** Bigger new files are left out of snapshots: they would be copied into .git before every turn. */
const MAX_NEW_FILE_BYTES = 50 * 1024 * 1024;
const MAX_DIFF_LINES = 1500;
const MAX_DIFF_LINES_TOTAL = 20_000;
const MAX_NEW_FILES_SHOWN = 200;
const MAX_NEW_FILE_DIFF_BYTES = 200 * 1024;

interface GitRun {
  ok: boolean;
  code: number;
  out: string;
  err: string;
}

interface GitOptions {
  env?: Record<string, string>;
  input?: string;
  timeout?: number;
}

function git(cwd: string, args: string[], opts: GitOptions = {}): Promise<GitRun> {
  const command = findTool('git');
  if (!command) return Promise.resolve({ ok: false, code: -1, out: '', err: 'git is not installed' });
  return new Promise((resolve) => {
    const child = execFile(
      command.file,
      ['-c', 'core.quotepath=false', '-c', 'core.longpaths=true', '-c', 'core.safecrlf=false', ...args],
      {
        cwd,
        timeout: opts.timeout ?? 30_000,
        windowsHide: true,
        maxBuffer: 64 * 1024 * 1024,
        env: {
          ...process.env,
          LC_ALL: 'C',
          GIT_TERMINAL_PROMPT: '0',
          // Reading must not take index.lock while an agent is using git in the same folder.
          GIT_OPTIONAL_LOCKS: '0',
          ...opts.env,
        },
      },
      (err, stdout, stderr) =>
        resolve({
          ok: !err,
          code: err ? (typeof err.code === 'number' ? err.code : -1) : 0,
          out: stdout,
          err: err?.killed ? 'git took too long' : stderr.trim() || (err ? err.message : ''),
        })
    );
    child.stdin?.on('error', () => {
      // git may exit before it reads everything; its exit code tells the story
    });
    child.stdin?.end(opts.input ?? '');
  });
}

async function must(run: Promise<GitRun>): Promise<string> {
  const res = await run;
  if (!res.ok) throw new Error(res.err);
  return res.out;
}

const lines = (text: string) => text.split(/\r?\n/).filter(Boolean);
const names = (text: string) => text.split('\0').filter(Boolean);

function notARepo(): string {
  return say('هذا المجلد ما فيه Git، فما نقدر نتابع التغييرات فيه.', 'This folder does not use Git, so changes cannot be tracked in it.');
}

/** Turns git's own error text into a sentence, and keeps the text when there is no better one. */
function explain(err: string): string {
  if (/git is not installed/.test(err)) return say('برنامج Git غير مثبت على هذا الجهاز.', 'Git is not installed on this PC.');
  if (/git took too long/.test(err)) return say('Git أخذ وقت طويل فوقفناه. جرّب مرة ثانية.', 'Git took too long and was stopped. Try again.');
  if (/not a git repository/i.test(err)) return notARepo();
  if (/dubious ownership/i.test(err)) {
    return say(
      'Git يرفض هذا المجلد لأن مالكه حساب ويندوز ثاني. انقل المشروع لمجلد يخصك أو غيّر مالكه.',
      'Git refuses this folder because another Windows account owns it. Move the project or change its owner.'
    );
  }
  if (/tell me who you are|unable to auto-detect email/i.test(err)) {
    return say('Git ما يعرف اسمك وبريدك. اضبطهم في Git مرة وحدة ثم جرّب.', 'Git does not know your name and email. Set them in Git once, then try again.');
  }
  if (/index\.lock/.test(err)) {
    return say('Git مشغول الحين بعملية ثانية في نفس المجلد. جرّب بعد ثواني.', 'Git is busy with something else in this folder. Try again in a few seconds.');
  }
  if (/would be overwritten/i.test(err)) {
    return say('عندك تعديلات غير محفوظة على نفس الملفات. احفظها أول ثم جرّب.', 'You have unsaved changes in the same files. Save them first, then try again.');
  }
  if (/could not resolve host|unable to access|timed out|connection/i.test(err)) {
    return say('ما قدرنا نوصل لموقع المشروع على الإنترنت. تأكد من الاتصال.', 'The online copy of the project could not be reached. Check your connection.');
  }
  if (/authentication failed|permission denied|could not read username|403/i.test(err)) {
    return say('حسابك ما عنده صلاحية على نسخة المشروع في الإنترنت.', 'Your account does not have access to the online copy of the project.');
  }
  if (/\[rejected\]|non-fast-forward|fetch first/i.test(err)) {
    return say('في تعديلات أحدث على الإنترنت. اضغط تحديث وادمجها، ثم ارفع.', 'There are newer changes online. Fetch and merge them, then upload again.');
  }
  return err.slice(0, 400);
}

const failed = (err: string): Result => ({ ok: false, message: explain(err) });

interface Repo {
  dir: string;
  gitDir: string;
  /** Path of `dir` inside the repository, empty at its root. */
  prefix: string;
  index: string;
  refs: string;
}

const openRepos = new Map<string, Repo>();

/** Null when the folder is not in a git repository. */
async function openRepo(projectDir: string): Promise<Repo | null> {
  const known = openRepos.get(projectDir);
  if (known && fs.existsSync(known.gitDir) && (!known.prefix || !fs.existsSync(path.join(projectDir, '.git')))) return known;

  const res = await git(projectDir, ['rev-parse', '--is-inside-work-tree', '--show-prefix', '--absolute-git-dir', '--git-path', 'index']);
  if (!res.ok && !/not a git repository/i.test(res.err)) throw new Error(res.err);
  const [inside, prefix, gitDir, index] = res.out.split(/\r?\n/);
  if (inside !== 'true') return null;
  // Linked worktrees and subfolders share one ref store, so each folder gets its own group.
  const worktree = /[\\/]worktrees[\\/]([^\\/]+)$/.exec(gitDir)?.[1] ?? '';
  const key = crypto.createHash('sha1').update(`${worktree}|${prefix}`).digest('hex').slice(0, 8);
  const repo = { dir: projectDir, gitDir, prefix, index: path.resolve(projectDir, index), refs: `refs/meshdev/snapshots/${key}` };
  openRepos.set(projectDir, repo);
  return repo;
}

interface FolderState {
  raw: string;
  branch: string;
  /** Empty before the first commit. */
  commit: string;
  staged: number;
  /** Tracked files that differ from the index, including deleted ones. */
  edited: string[];
  submodules: Set<string>;
  untracked: string[];
}

async function readState(repo: Repo): Promise<FolderState> {
  const raw = await must(git(repo.dir, ['status', '--porcelain=v2', '--branch', '-uall', '--no-renames', '-z', '--', '.']));
  const state: FolderState = { raw, branch: '', commit: '', staged: 0, edited: [], submodules: new Set(), untracked: [] };
  for (const entry of names(raw)) {
    const [kind, status, sub] = entry.split(' ', 3);
    if (kind === '#') {
      const value = entry.slice(status.length + 3);
      if (status === 'branch.head' && value !== '(detached)') state.branch = value;
      if (status === 'branch.oid' && value !== '(initial)') state.commit = value;
      continue;
    }
    // The path is the last field and may have spaces: 8 fields come before it, or 10 in a conflict.
    const file = entry.split(' ').slice(kind === '?' ? 1 : kind === 'u' ? 10 : 8).join(' ').slice(repo.prefix.length);
    if (kind === '?') state.untracked.push(file);
    else if (kind === '1' && status[1] === '.') state.staged++;
    else {
      state.edited.push(file);
      if (sub.startsWith('S')) state.submodules.add(file);
    }
  }
  return state;
}

export async function getGitStatus(projectDir: string): Promise<GitStatus> {
  try {
    const repo = await openRepo(projectDir);
    if (repo) {
      const [state, remote] = await Promise.all([readState(repo), git(projectDir, ['remote'])]);
      return {
        isRepo: true,
        branch: state.branch,
        commitSha: state.commit.slice(0, 7),
        dirtyCount: state.staged + state.edited.length + state.untracked.length,
        hasRemote: remote.out.trim() !== '',
      };
    }
  } catch (err) {
    console.error('[meshdev] git status:', err);
  }
  return { isRepo: false, branch: '', commitSha: '', dirtyCount: 0, hasRemote: false };
}

function segment(raw: string): string {
  const clean = raw.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return clean.slice(0, 32) || 'task';
}

/** Goes to the task's branch and creates it only when it does not exist. */
export async function createTaskBranch(
  projectDir: string,
  owner: string,
  taskId: string
): Promise<{ ok: boolean; branch: string; error?: string }> {
  const branch = `ai/${segment(owner)}/${segment(taskId)}`;
  const exists = await git(projectDir, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
  const res = await git(projectDir, exists.ok ? ['switch', branch] : ['switch', '-c', branch]);
  return res.ok ? { ok: true, branch } : { ok: false, branch, error: explain(res.err) };
}

function isSecretFile(relPath: string): boolean {
  const file = relPath.toLowerCase();
  const base = path.posix.basename(file);
  return (
    file.endsWith('.claude/settings.local.json') ||
    /^\.env(?:\.|$)|\.(?:pem|key)$/.test(base) ||
    ['.mcp.json', 'id_rsa', 'id_ed25519', 'credentials.json'].includes(base)
  );
}

export async function commitAndPush(projectDir: string, message: string): Promise<Result> {
  const add = await git(projectDir, ['add', '-A']);
  if (!add.ok) return failed(add.err);

  const stagedArgs = ['diff', '--cached', '--name-only', '-z'];
  const staged = names((await git(projectDir, stagedArgs)).out);
  const secrets = staged.filter(isSecretFile);
  if (secrets.length > 0) {
    const reset = await git(projectDir, ['reset', '-q', '--pathspec-from-file=-', '--pathspec-file-nul'], {
      input: secrets.map((file) => `:(top,literal)${file}`).join('\0'),
    });
    // Never commit when a file with secrets may still be staged.
    if (!reset.ok) return failed(reset.err);
  }

  const committed = staged.length > secrets.length;
  if (committed) {
    const commit = await git(projectDir, ['commit', '-m', message.trim()], { timeout: NETWORK_TIMEOUT });
    if (!commit.ok) return failed(commit.err);
  }

  const remotes = lines((await git(projectDir, ['remote'])).out);
  if (remotes.length === 0) {
    return committed
      ? { ok: true, message: say('انحفظت التغييرات على هذا الجهاز.', 'Changes were saved on this PC.') }
      : { ok: true, message: say('ما فيه تغييرات جديدة تنحفظ.', 'There is nothing new to save.') };
  }
  const branch = (await git(projectDir, ['branch', '--show-current'])).out.trim();
  if (!branch) {
    return { ok: false, message: say('انحفظت التغييرات، لكن المشروع مو على فرع عشان نرفعها.', 'Changes were saved, but the project is not on a branch, so they were not uploaded.') };
  }
  const remote = remotes.includes('origin') ? 'origin' : remotes[0];
  const push = await git(projectDir, ['push', '-u', remote, branch], { timeout: NETWORK_TIMEOUT });
  if (!push.ok) {
    return committed
      ? { ok: false, message: `${say('انحفظت التغييرات على جهازك، لكنها ما انرفعت.', 'Changes were saved on this PC but not uploaded.')} ${explain(push.err)}` }
      : failed(push.err);
  }
  return { ok: true, message: say('انحفظت التغييرات وانرفعت.', 'Changes were saved and uploaded.') };
}

export async function fetchTeamBranches(projectDir: string): Promise<Result> {
  if (!(await getGitStatus(projectDir)).hasRemote) {
    return { ok: false, message: say('المشروع ما له نسخة على الإنترنت.', 'This project has no online copy.') };
  }
  const res = await git(projectDir, ['fetch', '--all', '--prune'], { timeout: NETWORK_TIMEOUT });
  return res.ok ? { ok: true, message: say('وصلت آخر التغييرات.', 'Got the latest changes.') } : failed(res.err);
}

/** The commit a branch name points to, here or on the remote. */
async function resolveBranch(projectDir: string, branch: string): Promise<string | null> {
  for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`, `refs/remotes/${branch}`]) {
    const res = await git(projectDir, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
    if (res.ok) return res.out.trim();
  }
  return null;
}

function branchMissing(branch: string): string {
  return say(`ما لقينا الفرع "${branch}". اضغط تحديث ثم جرّب.`, `The branch "${branch}" was not found. Fetch, then try again.`);
}

function patchPath(header: string[]): string {
  const file = header.find((l) => l.startsWith('+++ b/')) ?? header.find((l) => l.startsWith('--- a/'));
  return file ? file.slice(6).replace(/\t$/, '') : '';
}

async function diffTracked(projectDir: string, range: string): Promise<FileDiff[]> {
  const flags = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--relative', '--numstat', '-z'];
  const full = await git(projectDir, [...flags, '-p', '--src-prefix=a/', '--dst-prefix=b/', range, '--']);
  // A diff too big for memory still gets the list of files.
  const out = full.ok ? full.out : await must(git(projectDir, [...flags, range, '--']));
  const end = out.indexOf('\0\0');
  const patches = new Map<string, string[]>();
  for (const chunk of (end < 0 ? '' : out.slice(end + 2)).split(/^diff --git .*\n/m).slice(1)) {
    const all = chunk.replace(/\n$/, '').split('\n').map((l) => l.replace(/\r$/, ''));
    const start = all.findIndex((l) => l.startsWith('@@'));
    if (start >= 0) patches.set(patchPath(all.slice(0, start)), all.slice(start));
  }

  let room = MAX_DIFF_LINES_TOTAL;
  return names(end < 0 ? out : out.slice(0, end)).map((entry): FileDiff => {
    const [added, removed, ...rest] = entry.split('\t');
    const file = rest.join('\t');
    const patch = patches.get(file);
    let diff: string[];
    if (added === '-') diff = [say('ملف غير نصي، ما ينعرض هنا.', 'Not a text file, so it is not shown here.')];
    else if (Number(added) + Number(removed) === 0) diff = [say('ما تغيّر محتوى الملف.', 'The contents did not change.')];
    else if (!patch || patch.length > MAX_DIFF_LINES || patch.length > room) {
      diff = [say('التغيير كبير، ما ينعرض هنا.', 'This change is too large to show here.')];
    } else {
      diff = patch;
      room -= patch.length;
    }
    return { path: file, added: Number(added) || 0, removed: Number(removed) || 0, diff };
  });
}

async function diffNewFile(projectDir: string, file: string): Promise<FileDiff | null> {
  const full = path.join(projectDir, file);
  try {
    const stat = await fs.promises.lstat(full);
    if (!stat.isFile()) return { path: file, added: 0, removed: 0, diff: [say('رابط لملف ثاني.', 'A link to another file.')] };
    if (stat.size > MAX_NEW_FILE_DIFF_BYTES) {
      return { path: file, added: 0, removed: 0, diff: [say('ملف جديد كبير، ما ينعرض هنا.', 'A new file that is too large to show here.')] };
    }
    const data = await fs.promises.readFile(full);
    if (data.subarray(0, 8000).includes(0)) {
      return { path: file, added: 0, removed: 0, diff: [say('ملف جديد غير نصي.', 'A new file that is not text.')] };
    }
    const content = data.toString('utf8').replace(/\r?\n$/, '').split(/\r?\n/);
    if (data.length === 0) return { path: file, added: 0, removed: 0, diff: [say('ملف جديد فاضي.', 'A new empty file.')] };
    if (content.length > MAX_DIFF_LINES) {
      return { path: file, added: content.length, removed: 0, diff: [say('ملف جديد كبير، ما ينعرض هنا.', 'A new file that is too large to show here.')] };
    }
    return { path: file, added: content.length, removed: 0, diff: [`@@ -0,0 +1,${content.length} @@`, ...content.map((l) => `+${l}`)] };
  } catch {
    // An agent may delete the file between listing and reading.
    return null;
  }
}

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export async function getWorkingDiff(projectDir: string): Promise<GitDiff> {
  let branch = '';
  try {
    const repo = await openRepo(projectDir);
    if (!repo) return { ok: false, branch, files: [], error: notARepo() };
    const state = await readState(repo);
    branch = state.branch;
    const [tracked, added] = await Promise.all([
      state.staged + state.edited.length > 0 ? diffTracked(projectDir, state.commit ? 'HEAD' : EMPTY_TREE) : [],
      Promise.all(state.untracked.slice(0, MAX_NEW_FILES_SHOWN).map((f) => diffNewFile(projectDir, f))),
    ]);
    const rest = state.untracked.slice(MAX_NEW_FILES_SHOWN).map(
      (file): FileDiff => ({ path: file, added: 0, removed: 0, diff: [say('ملف جديد.', 'A new file.')] })
    );
    const files = [...tracked, ...added.filter((f) => f !== null), ...rest];
    return { ok: true, branch, files: files.sort((a, b) => a.path.localeCompare(b.path)) };
  } catch (err) {
    return { ok: false, branch, files: [], error: explain(err instanceof Error ? err.message : String(err)) };
  }
}

export async function getBranchDiff(projectDir: string, branch: string): Promise<GitDiff> {
  const name = branch.trim();
  const commit = await resolveBranch(projectDir, name);
  if (!commit) return { ok: false, branch: name, files: [], error: branchMissing(name) };
  try {
    return { ok: true, branch: name, files: await diffTracked(projectDir, `HEAD...${commit}`) };
  } catch (err) {
    return { ok: false, branch: name, files: [], error: explain(err instanceof Error ? err.message : String(err)) };
  }
}

export async function mergeBranch(projectDir: string, branch: string, dryRun = false): Promise<Result> {
  const name = branch.trim();
  const commit = await resolveBranch(projectDir, name);
  if (!commit) return { ok: false, message: branchMissing(name) };

  // merge-tree works in memory: no file in the folder changes, even when there are conflicts.
  const trial = await git(projectDir, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', 'HEAD', commit]);
  if (trial.code === 1) {
    const files = [...new Set(names(trial.out).slice(1))];
    return {
      ok: false,
      message: `${say('ما ينفع الدمج التلقائي، نفس الملفات تغيّرت في الجهتين:', 'It cannot be merged automatically. Both sides changed the same files:')} ${files.slice(0, 10).join(say('، ', ', '))}`,
    };
  }
  if (!trial.ok) return failed(trial.err);
  if (dryRun) return { ok: true, message: say('الدمج ممكن بدون تعارض.', 'It can be merged without conflicts.') };

  // git itself refuses to merge over unsaved edits, so a failed snapshot is not a reason to stop.
  await takeSnapshot(projectDir, say(`قبل دمج ${name}`, `Before merging ${name}`)).catch(() => undefined);
  const merge = await git(projectDir, ['merge', '--no-ff', '--no-edit', '-m', `Merge ${name}`, commit], { timeout: NETWORK_TIMEOUT });
  return merge.ok ? { ok: true, message: say(`اندمج ${name}.`, `Merged ${name}.`) } : failed(merge.err);
}

// Snapshots: commits that only a ref under refs/meshdev/snapshots points to.
// They are built in a temporary index, so the user's index, branch and files are not touched.

const queues = new Map<string, Promise<unknown>>();

/** Two agents in one folder may start a turn together, and a restore must not overlap a snapshot. */
function inTurn<T>(projectDir: string, job: () => Promise<T>): Promise<T> {
  const key = path.resolve(projectDir).toLowerCase();
  const run = (queues.get(key) ?? Promise.resolve()).then(job, job);
  queues.set(key, run.catch(() => undefined));
  return run;
}

async function withTempIndex<T>(job: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'meshdev-'));
  try {
    return await job(tempDir);
  } finally {
    await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function statAll(dir: string, files: string[]): Promise<Map<string, fs.Stats | null>> {
  const stats = await Promise.all(files.map((file) => fs.promises.lstat(path.join(dir, file)).catch(() => null)));
  return new Map(files.map((file, i) => [file, stats[i]]));
}

const isFile = (stat: fs.Stats | null | undefined) => Boolean(stat?.isFile() || stat?.isSymbolicLink());

/** Writes the folder as it is now to a git tree. `also` names files to include even if git ignores them. */
async function writeTree(
  repo: Repo,
  index: string,
  state: FolderState,
  stats: Map<string, fs.Stats | null>,
  also: string[] = []
): Promise<string> {
  // Starting from the user's index, only files that differ from it have to be read.
  if (fs.existsSync(repo.index)) {
    const { atime, mtime } = await fs.promises.stat(repo.index);
    await fs.promises.copyFile(repo.index, index);
    // git compares file dates with the index date to notice edits made in the same instant.
    await fs.promises.utimes(index, atime, mtime);
  }
  // A tracked file that became a folder is replaced by the files inside it.
  const edited = state.edited.filter((f) => !stats.get(f)?.isDirectory() || state.submodules.has(f));
  const added = state.untracked.filter(
    (f) => !/(?:^|\/)node_modules\//.test(f) && isFile(stats.get(f)) && (stats.get(f)?.size ?? 0) <= MAX_NEW_FILE_BYTES
  );
  const alsoStats = await statAll(repo.dir, also);
  const files = [...edited, ...added, ...also.filter((f) => isFile(alsoStats.get(f)))];

  const run = (args: string[], input?: string) =>
    must(git(repo.dir, ['-c', 'core.splitIndex=false', ...args], { env: { GIT_INDEX_FILE: index }, input, timeout: 60_000 }));
  if (files.length > 0) await run(['update-index', '--add', '--remove', '--replace', '-z', '--stdin'], `${files.join('\0')}\0`);
  return (await run(['write-tree'])).trim();
}

interface SavedTree extends Snapshot {
  tree: string;
}

async function savedTrees(repo: Repo): Promise<SavedTree[]> {
  const format = '--format=%(refname:lstrip=4)%09%(tree)%09%(contents:subject)';
  const out = await must(git(repo.dir, ['for-each-ref', '--sort=-refname', format, repo.refs]));
  return lines(out).map((line) => {
    const [id, tree, label] = line.split('\t');
    return { id, tree, label, at: new Date(Number(id)).toISOString() };
  });
}

async function isSameFolder(repo: Repo, a: string, b: string): Promise<boolean> {
  if (a === b) return true;
  // In a subfolder the trees also hold the rest of the repository, which does not count.
  return repo.prefix !== '' && (await git(repo.dir, ['diff-tree', '--quiet', '-r', '--relative', a, b])).ok;
}

async function saveTree(repo: Repo, existing: SavedTree[], tree: string, label: string): Promise<void> {
  if (existing.length > 0 && (await isSameFolder(repo, existing[0].tree, tree))) return;
  const commit = await must(
    git(repo.dir, ['-c', 'i18n.commitEncoding=UTF-8', 'commit-tree', tree], {
      input: label.replace(/\s+/g, ' ').trim() || 'MeshDev',
      env: {
        GIT_AUTHOR_NAME: 'MeshDev',
        GIT_AUTHOR_EMAIL: 'meshdev@localhost',
        GIT_COMMITTER_NAME: 'MeshDev',
        GIT_COMMITTER_EMAIL: 'meshdev@localhost',
      },
    })
  );
  const id = Math.max(Date.now(), Number(existing[0]?.id ?? 0) + 1);
  const old = existing.slice(KEEP_SNAPSHOTS - 1).map((s) => `delete ${repo.refs}/${s.id}\n`);
  await must(git(repo.dir, ['update-ref', '--stdin'], { input: `create ${repo.refs}/${id} ${commit.trim()}\n${old.join('')}` }));
}

/** What each folder looked like at its newest snapshot. A turn that changed nothing then costs one git call. */
const lastSeen = new Map<string, string>();

/** Saves the folder's current state. Does nothing in a folder without git, or when nothing changed. */
export function takeSnapshot(projectDir: string, label: string): Promise<void> {
  return inTurn(projectDir, async () => {
    const repo = await openRepo(projectDir);
    if (!repo) return;
    const state = await readState(repo);
    const stats = await statAll(repo.dir, [...state.edited, ...state.untracked]);
    const look = state.raw + [...stats.values()].map((s) => (s ? `${s.mtimeMs}:${s.size}` : '-')).join();
    if (lastSeen.get(projectDir) === look) return;
    const [tree, existing] = await Promise.all([
      withTempIndex((temp) => writeTree(repo, path.join(temp, 'index'), state, stats)),
      savedTrees(repo),
    ]);
    await saveTree(repo, existing, tree, label);
    lastSeen.set(projectDir, look);
  });
}

export async function listSnapshots(projectDir: string): Promise<Snapshot[]> {
  const repo = await openRepo(projectDir).catch(() => null);
  return repo ? (await savedTrees(repo)).map(({ id, label, at }) => ({ id, label, at })) : [];
}

interface Change {
  path: string;
  removed: boolean;
}

async function changesBetween(repo: Repo, from: string, to: string): Promise<Change[]> {
  const out = names(await must(git(repo.dir, ['diff-tree', '-r', '--raw', '--no-renames', '--relative', '-z', from, to])));
  const changes: Change[] = [];
  for (let i = 0; i + 1 < out.length; i += 2) {
    const [oldMode, newMode, , , status] = out[i].slice(1).split(' ');
    // Mode 160000 is another repository inside this one. Its files are not ours to change.
    if (oldMode !== '160000' && newMode !== '160000') changes.push({ path: out[i + 1], removed: status === 'D' });
  }
  return changes;
}

/** Applies the changes to the folder and returns the files that could not be written or deleted. */
async function apply(repo: Repo, changes: Change[], index: string): Promise<string[]> {
  const stuck: string[] = [];
  for (const { path: file } of changes.filter((c) => c.removed)) {
    const full = path.join(repo.dir, file);
    try {
      await fs.promises.rm(full, { force: true });
      for (let dir = path.dirname(full); dir !== path.resolve(repo.dir); dir = path.dirname(dir)) await fs.promises.rmdir(dir);
    } catch (err) {
      // A folder that still has files stays. Only a file that is still there is a failure.
      if (fs.existsSync(full)) stuck.push(file);
      else if (!['ENOTEMPTY', 'ENOENT', 'EEXIST'].includes((err as NodeJS.ErrnoException).code ?? '')) stuck.push(file);
    }
  }
  const write = changes.filter((c) => !c.removed).map((c) => c.path);
  if (write.length === 0) return stuck;
  const res = await git(repo.dir, ['checkout-index', '-f', '-z', '--stdin'], {
    env: { GIT_INDEX_FILE: index },
    input: `${write.join('\0')}\0`,
    timeout: 60_000,
  });
  if (res.ok) return stuck;
  const failedFiles = write.filter((file) => res.err.includes(file));
  return [...stuck, ...(failedFiles.length > 0 ? failedFiles : [res.err.slice(0, 200)])];
}

export function restoreSnapshot(projectDir: string, id: string): Promise<Result> {
  return inTurn(projectDir, async () => {
    try {
      const repo = await openRepo(projectDir);
      if (!repo) return { ok: false, message: notARepo() };
      const existing = await savedTrees(repo);
      const target = existing.find((s) => s.id === id)?.tree;
      if (!target) return { ok: false, message: say('هذه النسخة ما عادت موجودة.', 'This saved state no longer exists.') };

      return await withTempIndex(async (temp) => {
        // Files the chosen state has must be in the copy of the present one, or undo could not bring them back.
        const wanted = names(await must(git(repo.dir, ['ls-tree', '-r', '-z', '--name-only', target])));
        const state = await readState(repo);
        const stats = await statAll(repo.dir, [...state.edited, ...state.untracked]);
        const current = await writeTree(repo, path.join(temp, 'now'), state, stats, wanted);
        lastSeen.delete(projectDir);
        await saveTree(repo, existing, current, say('قبل الرجوع لنسخة سابقة', 'Before going back to an earlier state'));

        const index = path.join(temp, 'target');
        await must(git(repo.dir, ['read-tree', target], { env: { GIT_INDEX_FILE: index } }));
        const changes = await changesBetween(repo, current, target);
        const isIgnoreFile = (c: Change) => path.posix.basename(c.path) === '.gitignore';

        // Ignore rules first: a file they cover again, such as .env, was left out on purpose and must stay.
        const stuck = await apply(repo, changes.filter(isIgnoreFile), index);
        let rest = changes.filter((c) => !isIgnoreFile(c));
        if (rest.length < changes.length) {
          const removed = rest.filter((c) => c.removed).map((c) => `${c.path}\0`).join('');
          const ignored = new Set(names((await git(repo.dir, ['check-ignore', '--no-index', '-z', '--stdin'], { input: removed })).out));
          rest = rest.filter((c) => !c.removed || !ignored.has(c.path));
        }
        stuck.push(...(await apply(repo, rest, index)));
        return stuck.length === 0
          ? { ok: true, message: say('رجع المجلد للنسخة اللي اخترتها. تقدر تتراجع من القائمة نفسها.', 'The folder is back to the state you chose. You can undo this from the same list.') }
          : { ok: false, message: `${say('رجعت أغلب الملفات، لكن هذه مفتوحة في برنامج ثاني:', 'Most files are back, but these are open in another program:')} ${stuck.slice(0, 10).join(say('، ', ', '))}` };
      });
    } catch (err) {
      return failed(err instanceof Error ? err.message : String(err));
    }
  });
}

/** Keeps a file out of commits on this PC only. The project's own .gitignore is not changed. */
export async function ignoreLocally(projectDir: string, file: string): Promise<void> {
  const res = await git(projectDir, ['rev-parse', '--show-prefix', '--git-path', 'info/exclude']);
  if (!res.ok || (await git(projectDir, ['check-ignore', '-q', '--no-index', file])).ok) return;
  const [prefix, excludePath] = res.out.split(/\r?\n/);
  const exclude = path.resolve(projectDir, excludePath);
  await fs.promises.mkdir(path.dirname(exclude), { recursive: true });
  const before = await fs.promises.readFile(exclude, 'utf8').catch(() => '');
  await fs.promises.appendFile(exclude, `${before && !before.endsWith('\n') ? '\n' : ''}/${prefix}${file}\n`);
}

/** What nobody wants in a saved state: downloaded packages, caches and files with passwords. */
const NEVER_TRACK = ['node_modules/', '.venv/', 'venv/', '__pycache__/', '.next/', '.godot/', '.gradle/', '.env', '.env.*', '!.env.example', 'Thumbs.db', '.DS_Store'];

export async function initRepo(projectDir: string): Promise<Result> {
  const dir = path.resolve(projectDir);
  // Every file below the folder is read before each turn, so a whole drive or user folder would never finish.
  if (!path.relative(dir, os.homedir()).startsWith('..')) {
    return { ok: false, message: say('هذا المجلد فيه كل ملفاتك. اختر مجلد المشروع نفسه.', 'This folder holds all your files. Use the folder of the project itself.') };
  }
  if (await openRepo(dir)) return { ok: true, message: say('التتبع شغال.', 'Change tracking is on.') };
  const init = await git(dir, ['init', '-b', 'main']);
  if (!init.ok) return failed(init.err);
  // Git for Windows rewrites line endings by default, and an undo must bring back the same bytes.
  await git(dir, ['config', 'core.autocrlf', 'false']);
  await fs.promises.appendFile(path.join(dir, '.git', 'info', 'exclude'), `${NEVER_TRACK.join('\n')}\n`);
  return { ok: true, message: say('اشتغل التتبع. من الحين تشوف كل تغيير وتقدر ترجعه.', 'Change tracking is on. From now on you can see every change and undo it.') };
}
