import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function runGit(
  cwd: string,
  args: string[],
  timeoutMs = 20000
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
        { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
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
    runGit(projectDir, ['status', '--porcelain']),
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
  const res = await runGit(projectDir, ['checkout', '-B', branch]);
  if (!res.ok) return { ok: false, branch, error: res.stderr.trim() };
  return { ok: true, branch };
}

export async function commitAndPush(
  projectDir: string,
  message: string
): Promise<{ ok: boolean; branch: string; commitSha: string; pushed: boolean; error?: string }> {
  const add = await runGit(projectDir, ['add', '-A']);
  if (!add.ok) return { ok: false, branch: '', commitSha: '', pushed: false, error: add.stderr.trim() };

  const st = await runGit(projectDir, ['status', '--porcelain']);
  if (st.stdout.trim().length > 0) {
    const cm = await runGit(projectDir, ['commit', '-m', message.trim() || 'MeshDev task update']);
    if (!cm.ok) return { ok: false, branch: '', commitSha: '', pushed: false, error: cm.stderr.trim() };
  }

  const br = (await runGit(projectDir, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
  const sha = (await runGit(projectDir, ['rev-parse', 'HEAD'])).stdout.trim();

  const rem = await runGit(projectDir, ['remote']);
  let pushed = false;
  if (rem.ok && rem.stdout.trim().length > 0) {
    const push = await runGit(projectDir, ['push', '-u', 'origin', br], 30000);
    if (!push.ok) {
      return { ok: false, branch: br, commitSha: sha, pushed: false, error: push.stderr.trim() };
    }
    pushed = true;
  }

  return { ok: true, branch: br, commitSha: sha, pushed };
}

export async function fetchTeamBranches(projectDir: string): Promise<{ ok: boolean; output: string }> {
  const res = await runGit(projectDir, ['fetch', '--all', '--prune'], 30000);
  return { ok: res.ok, output: (res.stdout + '\n' + res.stderr).trim() };
}

export interface DiffFileSummary {
  path: string;
  added: number;
  removed: number;
  diff: string;
}

export async function getBranchDiff(
  projectDir: string,
  branch: string
): Promise<{ ok: boolean; branch: string; files: DiffFileSummary[]; raw: string; error?: string }> {
  const target = branch.trim();
  if (!target || /[^A-Za-z0-9_./-]/.test(target)) {
    return { ok: false, branch: target, files: [], raw: '', error: 'Invalid branch name' };
  }
  // Compare against HEAD if branch exists locally or on origin
  const candidates = [target, `origin/${target}`];
  let ref: string | null = null;
  for (const c of candidates) {
    const check = await runGit(projectDir, ['rev-parse', '--verify', c]);
    if (check.ok) {
      ref = c;
      break;
    }
  }
  if (!ref) {
    return { ok: false, branch: target, files: [], raw: '', error: `Branch "${target}" not found locally (try Fetch first)` };
  }

  const diffRes = await runGit(projectDir, ['diff', `HEAD...${ref}`]);
  const raw = diffRes.stdout || (await runGit(projectDir, ['show', '--stat', '--patch', ref])).stdout;

  const files: DiffFileSummary[] = [];
  const chunks = raw.split(/^diff --git /m).filter((c) => c.trim().length > 0);
  for (const chunk of chunks.slice(0, 40)) {
    const lines = chunk.split(/\r?\n/);
    const header = lines[0] || '';
    const m = /b\/(.+)$/.exec(header);
    const filePath = m ? m[1] : header.slice(0, 80);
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

export async function createSafetyCheckpoint(
  projectDir: string,
  label = 'meshdev-auto'
): Promise<{ ok: boolean; ref?: string; note: string }> {
  const st = await runGit(projectDir, ['status', '--porcelain']);
  if (!st.ok) return { ok: false, note: 'Not a git repository' };
  if (st.stdout.trim().length === 0) {
    return { ok: true, note: 'Working tree already clean' };
  }
  const msg = `meshdev-checkpoint:${label}:${Date.now()}`;
  const res = await runGit(projectDir, ['stash', 'push', '-u', '-m', msg]);
  if (!res.ok) return { ok: false, note: res.stderr.trim() };
  // Immediately re-apply so working tree keeps user edits while stash holds a rollback copy.
  await runGit(projectDir, ['stash', 'apply', 'stash@{0}']);
  return { ok: true, ref: 'stash@{0}', note: `Saved checkpoint (${msg})` };
}

export async function rollbackLastCheckpoint(projectDir: string): Promise<{ ok: boolean; note: string }> {
  const list = await runGit(projectDir, ['stash', 'list']);
  const firstLine = list.stdout.split(/\r?\n/).find((l) => l.includes('meshdev-checkpoint:'));
  if (!firstLine) return { ok: false, note: 'No MeshDev checkpoint found' };
  const refMatch = /^(stash@\{\d+\})/.exec(firstLine.trim());
  if (!refMatch) return { ok: false, note: 'Could not parse stash ref' };
  const res = await runGit(projectDir, ['stash', 'apply', refMatch[1]]);
  return { ok: res.ok, note: res.ok ? `Restored ${refMatch[1]}` : res.stderr.trim() };
}

export async function mergeBranchSafe(
  projectDir: string,
  branch: string,
  dryRun = false
): Promise<{ ok: boolean; output: string }> {
  const target = branch.trim();
  if (!target || /[^A-Za-z0-9_./-]/.test(target)) {
    return { ok: false, output: 'Invalid branch name' };
  }
  const args = dryRun ? ['merge', '--no-commit', '--no-ff', target] : ['merge', '--no-ff', target];
  const res = await runGit(projectDir, args, 25000);
  if (dryRun) {
    await runGit(projectDir, ['merge', '--abort']);
  }
  return { ok: res.ok, output: (res.stdout + '\n' + res.stderr).trim() };
}
