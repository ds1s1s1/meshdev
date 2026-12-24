import fs from 'node:fs';
import { normalizeRepoPath } from '@meshdev/protocol';
import path from 'node:path';

/**
 * Claude Code PreToolUse hook to block edits to files locked by a peer agent.
 * Reads JSON payload from stdin, checks Hub `/locks/check`, exits 2 on conflict, 0 otherwise.
 */

const HUB_URL = (process.env.MESHDEV_HUB_URL || 'http://127.0.0.1:3847').replace(/\/+$/, '');
const ROOM_CODE = (process.env.MESHDEV_ROOM || '').trim().toUpperCase();
const ROOM_TOKEN = (process.env.MESHDEV_TOKEN || '').trim();
const AGENT_ID = (process.env.MESHDEV_AGENT_ID || 'claude-code').trim();
const REPO_ROOT = process.env.MESHDEV_REPO_ROOT || process.cwd();

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function resolveRealPathNearestAncestor(targetPath: string): string {
  const missing: string[] = [];
  let current = path.resolve(targetPath);
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    missing.unshift(path.basename(current));
    current = parent;
  }
  const realBase = fs.existsSync(current) ? fs.realpathSync(current) : current;
  return missing.length > 0 ? path.join(realBase, ...missing) : realBase;
}

function toRepoRelative(filePath: string): string | null {
  const raw = filePath.trim();
  if (!path.isAbsolute(raw)) {
    return normalizeRepoPath(raw);
  }
  let resolvedTarget = raw;
  let resolvedRoot = REPO_ROOT;
  try {
    resolvedTarget = resolveRealPathNearestAncestor(raw);
    resolvedRoot = resolveRealPathNearestAncestor(REPO_ROOT);
  } catch {
    // fallback to provided path
  }
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (!rel || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || path.isAbsolute(rel)) {
    return null;
  }
  return normalizeRepoPath(rel);
}

async function main() {
  if (!ROOM_CODE || !ROOM_TOKEN) {
    // Not configured for a room; allow tool call without blocking unrelated projects.
    process.exit(0);
  }

  const raw = (await readStdin()).trim();
  if (!raw) process.exit(0);

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    process.exit(0);
  }

  const toolInput = (payload.tool_input ?? payload.input ?? {}) as Record<string, unknown>;
  const target =
    typeof toolInput.file_path === 'string'
      ? toolInput.file_path
      : typeof toolInput.path === 'string'
        ? toolInput.path
        : null;

  if (!target) {
    process.exit(0);
  }

  let repoPath: string | null;
  try {
    repoPath = toRepoRelative(target);
  } catch {
    process.exit(0);
  }
  if (!repoPath) process.exit(0);

  try {
    const res = await fetch(`${HUB_URL}/api/rooms/${encodeURIComponent(ROOM_CODE)}/locks/check`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ROOM_TOKEN}`,
      },
      body: JSON.stringify({ agentId: AGENT_ID, paths: [repoPath] }),
      // Every edit waits for this answer, so a hub that went to sleep must not hold the agent up.
      signal: AbortSignal.timeout(3000),
    });

    if (!res.ok) {
      // Fail-open on transient Hub errors so developers are never stranded offline.
      process.exit(0);
    }

    const result = (await res.json()) as {
      allowed: boolean;
      conflicts?: Array<{ path: string; lock: { pattern: string; agentId: string; expiresAt: string } }>;
    };

    if (!result.allowed && result.conflicts && result.conflicts.length > 0) {
      const c = result.conflicts[0];
      process.stderr.write(
        `[MeshDev Lock Guard] Blocked edit to "${c.path}": locked by peer "${c.lock.agentId}" (pattern "${c.lock.pattern}", expires ${c.lock.expiresAt}). Coordinate via mesh_send or wait for release.\n`
      );
      process.exit(2);
    }
  } catch {
    // Fail-open if Hub unreachable
    process.exit(0);
  }

  process.exit(0);
}

main().catch(() => process.exit(0));
