import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// Windows looks for a program in the working directory before PATH, so a project that contains its own
// git.exe, claude.exe or taskkill.exe would get it started. This turns that off for the whole process.
process.env.NoDefaultCurrentDirectoryInExePath = '1';

// Killing git half-way leaves index.lock behind and unfinished changes, so commands that write get a long time.
const WRITE_TIMEOUT_MS = 10 * 60_000;
const NETWORK_TIMEOUT_MS = 5 * 60_000;

function runGit(
  cwd: string,
  args: string[],
  timeoutMs = 20000,
  env: NodeJS.ProcessEnv = process.env
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    if (!cwd || !fs.existsSync(cwd)) {
      resolve({ ok: false, stdout: '', stderr: 'Project directory does not exist' });
      return;
    }
    try {
      execFile(
        'git',
        args,
        { cwd, env, timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
        (err, stdout, stderr) => {
          resolve({
            ok: !err,
            stdout: String(stdout || ''),
            stderr: String(stderr || (err ? err.message : '')),
          });
        }
      );
    } catch (err) {
      resolve({ ok: false, stdout: '', stderr: err instanceof Error ? err.message : String(err) });
    }
  });
}

export interface GitStatusInfo {
  isRepo: boolean;
  branch: string;
  commitSha: string;
  hasRemote: boolean;
  dirtyCount: number;
  changedFiles: string[];
  localBranches: string[];
  remoteBranches: string[];
}

export async function getGitStatus(projectDir: string): Promise<GitStatusInfo> {
  const inside = await runGit(projectDir, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || inside.stdout.trim() !== 'true') {
    return {
      isRepo: false,
      branch: '',
      commitSha: '',
      hasRemote: false,
      dirtyCount: 0,
      changedFiles: [],
      localBranches: [],
      remoteBranches: [],
    };
  }

  const [br, sha, st, rem, lb, rb] = await Promise.all([
    runGit(projectDir, ['rev-parse', '--abbrev-ref', 'HEAD']),
    runGit(projectDir, ['rev-parse', '--short', 'HEAD']),
    runGit(projectDir, ['-c', 'core.quotepath=false', 'status', '--porcelain']),
    runGit(projectDir, ['remote']),
    runGit(projectDir, ['branch', '--format=%(refname:short)']),
    runGit(projectDir, ['branch', '-r', '--format=%(refname:short)']),
  ]);

  const changedFiles = st.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  return {
    isRepo: true,
    branch: br.ok ? br.stdout.trim() : '',
    commitSha: sha.ok ? sha.stdout.trim() : '',
    hasRemote: rem.ok && rem.stdout.trim().length > 0,
    dirtyCount: changedFiles.length,
    changedFiles,
    localBranches: lb.ok ? lb.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [],
    remoteBranches: rb.ok
      ? rb.stdout
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter((s) => s && !s.includes('HEAD'))
      : [],
  };
}

function sanitizeSegment(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'task'
  );
}

export async function createTaskBranch(
  projectDir: string,
  owner: string,
  taskId: string
): Promise<{ ok: boolean; branch: string; error?: string }> {
  const branch = `ai/${sanitizeSegment(owner)}/${sanitizeSegment(taskId)}`;
  const exists = await runGit(projectDir, ['rev-parse', '-q', '--verify', `refs/heads/${branch}`]);
  const res = await runGit(
    projectDir,
    exists.ok ? ['checkout', branch, '--'] : ['checkout', '-b', branch],
    WRITE_TIMEOUT_MS
  );
  if (!res.ok) return { ok: false, branch, error: res.stderr.trim() };
  return { ok: true, branch };
}

const SENSITIVE_EXACT = new Set([
  '.mcp.json',
  '.claude/settings.local.json',
]);

function isSensitiveRepoPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/').toLowerCase();
  if (SENSITIVE_EXACT.has(norm)) return true;
  const base = path.posix.basename(norm);
  if (base === '.env' || base.startsWith('.env.')) return true;
  if (base.endsWith('.pem') || base.endsWith('.key')) return true;
  return base === 'id_rsa' || base === 'id_ed25519' || base === 'credentials.json';
}

export async function commitAndPush(
  projectDir: string,
  message: string
): Promise<{ ok: boolean; branch: string; commitSha: string; pushed: boolean; error?: string }> {
  const fail = (error: string) => ({ ok: false, branch: '', commitSha: '', pushed: false, error: error.trim() });
  const add = await runGit(projectDir, ['add', '-A'], WRITE_TIMEOUT_MS);
  if (!add.ok) return fail(add.stderr);

  // Unstage any local tokens, keys, or .env files (including deleted or nested files).
  const stagedRaw = await runGit(projectDir, ['-c', 'core.quotepath=false', 'diff', '--cached', '--name-only', '-z']);
  // Without a reliable list a secret could be pushed, so stop instead of committing.
  if (!stagedRaw.ok) return fail(stagedRaw.stderr);
  for (const rel of stagedRaw.stdout.split('\0').filter(Boolean)) {
    if (isSensitiveRepoPath(rel)) {
      const reset = await runGit(projectDir, ['reset', '-q', 'HEAD', '--', rel]);
      if (!reset.ok) return fail(reset.stderr);
    }
  }

  const st = await runGit(projectDir, ['diff', '--cached', '--name-only']);
  if (st.stdout.trim().length > 0) {
    const cm = await runGit(projectDir, ['commit', '-m', message.trim() || 'MeshDev task update'], WRITE_TIMEOUT_MS);
    if (!cm.ok) return fail(cm.stderr || cm.stdout);
  }

  const br = (await runGit(projectDir, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
  const sha = (await runGit(projectDir, ['rev-parse', 'HEAD'])).stdout.trim();

  const rem = await runGit(projectDir, ['remote']);
  let pushed = false;
  if (rem.ok && rem.stdout.trim().length > 0) {
    const push = await runGit(projectDir, ['push', '-u', 'origin', br], NETWORK_TIMEOUT_MS);
    if (!push.ok) {
      return { ok: false, branch: br, commitSha: sha, pushed: false, error: push.stderr.trim() };
    }
    pushed = true;
  }

  return { ok: true, branch: br, commitSha: sha, pushed };
}

export async function fetchTeamBranches(projectDir: string): Promise<{ ok: boolean; output: string }> {
  const res = await runGit(projectDir, ['fetch', '--all', '--prune'], NETWORK_TIMEOUT_MS);
  return { ok: res.ok, output: (res.stdout + '\n' + res.stderr).trim() };
}

export interface DiffFileSummary {
  path: string;
  added: number;
  removed: number;
  diff: string;
}

function isValidBranchName(raw: string): boolean {
  const target = raw.trim();
  if (!target || target.length > 128) return false;
  if (target.startsWith('-') || target.includes('..') || target.includes('@{')) return false;
  return /^[A-Za-z0-9_./-]+$/.test(target);
}

/** Teammates' branches usually exist only as origin/<name>. */
async function resolveBranchRef(projectDir: string, branch: string): Promise<string | null> {
  for (const c of [branch, `origin/${branch}`]) {
    const check = await runGit(projectDir, ['rev-parse', '--verify', '--end-of-options', c]);
    if (check.ok) return c;
  }
  return null;
}

export async function getBranchDiff(
  projectDir: string,
  branch: string
): Promise<{ ok: boolean; branch: string; files: DiffFileSummary[]; raw: string; error?: string }> {
  const target = branch.trim();
  if (!isValidBranchName(target)) {
    return { ok: false, branch: target, files: [], raw: '', error: 'Invalid branch name' };
  }
  // Compare against HEAD if branch exists locally or on origin
  const ref = await resolveBranchRef(projectDir, target);
  if (!ref) {
    return { ok: false, branch: target, files: [], raw: '', error: `Branch "${target}" not found locally (try Fetch first)` };
  }

  const diffRes = await runGit(projectDir, ['-c', 'core.quotepath=false', 'diff', `HEAD...${ref}`]);
  if (!diffRes.ok) {
    return { ok: false, branch: target, files: [], raw: '', error: diffRes.stderr.trim() };
  }
  const raw = diffRes.stdout;

  const parseChunkPath = (lines: string[]): string => {
    for (const l of lines) {
      if (l.startsWith('+++ b/')) return l.slice(6).replace(/\t$/, '');
      if (l.startsWith('rename to ')) return l.slice(10);
    }
    for (const l of lines) {
      if (l.startsWith('--- a/')) return l.slice(6).replace(/\t$/, '');
    }
    const header = lines[0] || '';
    if (header.startsWith('a/')) {
      const rest = header.slice(2);
      for (let idx = rest.indexOf(' b/'); idx >= 0; idx = rest.indexOf(' b/', idx + 1)) {
        if (rest.slice(0, idx) === rest.slice(idx + 3)) return rest.slice(0, idx);
      }
    }
    return header.slice(0, 80);
  };

  const files: DiffFileSummary[] = [];
  const chunks = raw.split(/^diff --git /m).filter((c) => c.trim().length > 0);
  for (const chunk of chunks.slice(0, 40)) {
    const lines = chunk.split(/\r?\n/);
    const filePath = parseChunkPath(lines);
    let added = 0;
    let removed = 0;
    for (const l of lines) {
      if (l.startsWith('+') && !l.startsWith('+++')) added++;
      else if (l.startsWith('-') && !l.startsWith('---')) removed++;
    }
    files.push({
      path: filePath,
      added,
      removed,
      diff: 'diff --git ' + lines.slice(0, 220).join('\n'),
    });
  }

  return { ok: true, branch: ref, files, raw: raw.slice(0, 120_000) };
}

/**
 * Saves the working tree, new files included, as a stash entry without touching any file on disk.
 * `git stash push` removes the edits and writes them back, which loses them when a file is open in another program.
 */
export async function createSafetyCheckpoint(
  projectDir: string,
  label = 'meshdev-auto'
): Promise<{ ok: boolean; ref?: string; note: string }> {
  const st = await runGit(projectDir, ['status', '--porcelain']);
  if (!st.ok) return { ok: false, note: 'Not a git repository' };
  if (st.stdout.trim().length === 0) {
    return { ok: true, note: 'Working tree already clean' };
  }
  const head = await runGit(projectDir, ['rev-parse', '-q', '--verify', 'HEAD']);
  if (!head.ok) return { ok: false, note: 'The repository has no commits yet' };
  const indexRel = await runGit(projectDir, ['rev-parse', '--git-path', 'index']);
  if (!indexRel.ok) return { ok: false, note: indexRel.stderr.trim() };

  const msg = `meshdev-checkpoint:${label}:${Date.now()}`;
  const indexFile = path.resolve(projectDir, indexRel.stdout.trim());
  const tempIndex = `${indexFile}.meshdev-checkpoint`;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_INDEX_FILE: tempIndex,
    GIT_AUTHOR_NAME: 'MeshDev',
    GIT_AUTHOR_EMAIL: 'meshdev@localhost',
    GIT_COMMITTER_NAME: 'MeshDev',
    GIT_COMMITTER_EMAIL: 'meshdev@localhost',
  };
  const git = async (...args: string[]): Promise<string> => {
    const res = await runGit(projectDir, args, WRITE_TIMEOUT_MS, env);
    if (!res.ok) throw new Error(res.stderr.trim() || `git ${args[0]} failed`);
    return res.stdout.trim();
  };
  try {
    if (fs.existsSync(indexFile)) fs.copyFileSync(indexFile, tempIndex);
    await git('add', '-A');
    const tree = await git('write-tree');
    const base = head.stdout.trim();
    // A stash entry is a commit whose parents are HEAD and a commit of the index.
    const index = await git('commit-tree', tree, '-p', base, '-m', msg);
    const stash = await git('commit-tree', tree, '-p', base, '-p', index, '-m', msg);
    await git('stash', 'store', '-m', msg, stash);
  } catch (err) {
    return { ok: false, note: err instanceof Error ? err.message : String(err) };
  } finally {
    fs.rmSync(tempIndex, { force: true });
  }
  return { ok: true, ref: 'stash@{0}', note: `Saved checkpoint (${msg})` };
}

export async function rollbackLastCheckpoint(projectDir: string): Promise<{ ok: boolean; note: string }> {
  const list = await runGit(projectDir, ['stash', 'list', '--format=%H %gs']);
  const line = list.stdout.split(/\r?\n/).find((l) => l.includes('meshdev-checkpoint:'));
  if (!line) return { ok: false, note: 'No MeshDev checkpoint found' };
  const sha = line.split(' ')[0];

  // Git refuses to restore over changed files, so first move the current state into its own stash entry.
  const saved = `meshdev-before-rollback:${Date.now()}`;
  const push = await runGit(projectDir, ['stash', 'push', '-u', '-m', saved], WRITE_TIMEOUT_MS);
  if (!push.ok) {
    return { ok: false, note: `${push.stderr.trim()} (current files are kept in the stash as "${saved}")` };
  }
  const res = await runGit(projectDir, ['stash', 'apply', sha], WRITE_TIMEOUT_MS);
  return { ok: res.ok, note: res.ok ? `Restored ${line.slice(sha.length + 1)}` : res.stderr.trim() };
}

export async function mergeBranchSafe(
  projectDir: string,
  branch: string,
  dryRun = false
): Promise<{ ok: boolean; output: string }> {
  const target = branch.trim();
  if (!isValidBranchName(target)) {
    return { ok: false, output: 'Invalid branch name' };
  }
  const ref = await resolveBranchRef(projectDir, target);
  if (!ref) return { ok: false, output: `Branch "${target}" not found (try Fetch first)` };
  if (dryRun) {
    const existingMerge = await runGit(projectDir, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
    if (existingMerge.ok) {
      return { ok: false, output: 'A merge is already in progress in this repository. Finish or abort it first.' };
    }
    const res = await runGit(projectDir, ['merge', '--no-commit', '--no-ff', '--end-of-options', ref], WRITE_TIMEOUT_MS);
    const afterMerge = await runGit(projectDir, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
    if (afterMerge.ok) {
      await runGit(projectDir, ['merge', '--abort']);
    }
    return { ok: res.ok, output: (res.stdout + '\n' + res.stderr).trim() };
  }
  const res = await runGit(projectDir, ['merge', '--no-ff', '--end-of-options', ref], WRITE_TIMEOUT_MS);
  return { ok: res.ok, output: (res.stdout + '\n' + res.stderr).trim() };
}
