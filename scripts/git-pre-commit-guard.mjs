#!/usr/bin/env node
import { execFileSync } from 'node:child_process';

// Windows would otherwise start a git.exe that lies in the project folder.
process.env.NoDefaultCurrentDirectoryInExePath = '1';

if (process.env.MESHDEV_BYPASS_GUARD === '1') {
  process.exit(0);
}

const HUB_URL = (process.env.MESHDEV_HUB_URL || 'http://127.0.0.1:3847').replace(/\/+$/, '');
const ROOM_CODE = (process.env.MESHDEV_ROOM || '').trim().toUpperCase();
const ROOM_TOKEN = (process.env.MESHDEV_TOKEN || '').trim();
const AGENT_ID = (process.env.MESHDEV_AGENT_ID || 'local-dev').trim();

if (!ROOM_CODE || !ROOM_TOKEN) {
  process.exit(0);
}

let staged = [];
try {
  const output = execFileSync('git', ['-c', 'core.quotepath=false', 'diff', '--cached', '--name-only'], { encoding: 'utf8' });
  staged = output
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
} catch {
  process.exit(0);
}

if (staged.length === 0) {
  process.exit(0);
}

try {
  const res = await fetch(`${HUB_URL}/api/rooms/${encodeURIComponent(ROOM_CODE)}/locks/check`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ROOM_TOKEN}`,
    },
    body: JSON.stringify({ agentId: AGENT_ID, paths: staged }),
    signal: AbortSignal.timeout(3000),
  });

  if (!res.ok) {
    process.exit(0);
  }

  const data = await res.json();
  if (!data.allowed && Array.isArray(data.conflicts) && data.conflicts.length > 0) {
    console.error('[MeshDev Pre-Commit Guard] Commit blocked due to active peer file locks:');
    for (const c of data.conflicts) {
      console.error(`  - ${c.path} (locked by ${c.lock.agentId}, pattern "${c.lock.pattern}", expires ${c.lock.expiresAt})`);
    }
    console.error('Set MESHDEV_BYPASS_GUARD=1 to override intentionally.');
    process.exit(2);
  }
} catch {
  // Fail-open if Hub is unreachable
  process.exit(0);
}
