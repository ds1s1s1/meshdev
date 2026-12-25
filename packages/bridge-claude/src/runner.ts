import { spawn, type ChildProcess } from 'node:child_process';
import WebSocket from 'ws';
import { formatPeerEnvelope, isSafeCliToken, type Message, type WsEvent } from '@meshdev/protocol';

// Windows would otherwise start a program with the same name from the project folder before looking in PATH.
process.env.NoDefaultCurrentDirectoryInExePath = '1';

const HUB_URL = (process.env.MESHDEV_HUB_URL || 'http://127.0.0.1:3847').replace(/\/+$/, '');
const ROOM_CODE = (process.env.MESHDEV_ROOM || '').trim().toUpperCase();
const ROOM_TOKEN = (process.env.MESHDEV_TOKEN || '').trim();
const AGENT_ID = (process.env.MESHDEV_AGENT_ID || 'claude-code').trim();
const SESSION_ID = (process.env.MESHDEV_CLAUDE_SESSION_ID || '').trim();
const DEFAULT_MODEL = (process.env.MESHDEV_MODEL || '').trim();
const DEFAULT_EFFORT = (process.env.MESHDEV_EFFORT || '').trim();
const CLAUDE_BIN = (process.env.CLAUDE_BIN || 'claude').trim();

if (!ROOM_CODE || !ROOM_TOKEN) {
  console.error('[meshdev-claude-runner] MESHDEV_ROOM and MESHDEV_TOKEN are required.');
  process.exit(1);
}

const queue: string[] = [];
let running = false;
let activeChild: ChildProcess | null = null;

function killTree(child: ChildProcess | null) {
  if (!child?.pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    // ignore
  }
}

function runClaudePrompt(envelope: string): Promise<void> {
  return new Promise((resolve) => {
    const args = ['-p', envelope];
    if (SESSION_ID && isSafeCliToken(SESSION_ID)) args.push('--resume', SESSION_ID);
    if (DEFAULT_MODEL && isSafeCliToken(DEFAULT_MODEL)) args.push('--model', DEFAULT_MODEL);
    if (DEFAULT_EFFORT && isSafeCliToken(DEFAULT_EFFORT)) args.push('--effort', DEFAULT_EFFORT);
    const child = spawn(CLAUDE_BIN, args, {
      stdio: 'inherit',
      shell: false,
      env: {
        ...process.env,
        ...(DEFAULT_EFFORT && isSafeCliToken(DEFAULT_EFFORT) ? { CLAUDE_CODE_EFFORT_LEVEL: DEFAULT_EFFORT } : {}),
      },
    });
    activeChild = child;
    child.on('error', (err) => {
      console.error('[meshdev-claude-runner] spawn error:', err.message);
      activeChild = null;
      resolve();
    });
    child.on('close', () => {
      activeChild = null;
      resolve();
    });
  });
}

async function drainQueue() {
  if (running) return;
  running = true;
  while (queue.length > 0) {
    const next = queue.shift()!;
    await runClaudePrompt(next);
  }
  running = false;
}

function connect() {
  const wsBase = HUB_URL.replace(/^http/i, 'ws');
  const url = `${wsBase}/ws?room=${encodeURIComponent(ROOM_CODE)}&agentId=${encodeURIComponent(AGENT_ID)}`;
  const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${ROOM_TOKEN}` } });

  ws.on('open', () => {
    process.stdout.write(`[meshdev-claude-runner] Connected to ${ROOM_CODE} as ${AGENT_ID} (fallback CLI mode)\n`);
  });

  ws.on('message', (raw) => {
    let ev: WsEvent;
    try {
      ev = JSON.parse(String(raw)) as WsEvent;
    } catch {
      return;
    }
    if (ev.type === 'room.emergency_stop') {
      queue.length = 0;
      killTree(activeChild);
      activeChild = null;
      console.warn('[meshdev-claude-runner] Emergency STOP ALL received — halted.');
      return;
    }
    if (ev.type === 'peer.wake' || ev.type === 'human.directive') {
      const msg = ev.payload as Message;
      if (msg.senderId === AGENT_ID) return;
      if (ev.targetAgent && ev.targetAgent !== AGENT_ID) return;
      const envelope = formatPeerEnvelope({
        roomCode: ROOM_CODE,
        senderName: msg.senderName,
        senderOwner: msg.senderOwner,
        msgType: msg.msgType,
        taskId: msg.taskId,
        body: msg.body,
      });
      queue.push(envelope);
      if (queue.length > 20) queue.shift();
      void drainQueue();
    }
  });

  ws.on('close', () => {
    process.stdout.write('[meshdev-claude-runner] Disconnected; reconnecting in 3s...\n');
    setTimeout(connect, 3000);
  });

  ws.on('error', (err) => {
    console.error('[meshdev-claude-runner] ws error:', err.message);
  });
}

connect();
