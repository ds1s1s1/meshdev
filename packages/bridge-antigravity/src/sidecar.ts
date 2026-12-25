import { spawn, type ChildProcess } from 'node:child_process';
import WebSocket from 'ws';
import { formatMeshEventEnvelope, formatPeerEnvelope, isSafeCliToken, type Message, type WsEvent } from '@meshdev/protocol';

// Windows would otherwise start a program with the same name from the project folder before looking in PATH.
process.env.NoDefaultCurrentDirectoryInExePath = '1';

const HUB_URL = (process.env.MESHDEV_HUB_URL || 'http://127.0.0.1:3847').replace(/\/+$/, '');
const ROOM_CODE = (process.env.MESHDEV_ROOM || '').trim().toUpperCase();
const ROOM_TOKEN = (process.env.MESHDEV_TOKEN || '').trim();
const AGENT_ID = (process.env.MESHDEV_AGENT_ID || 'antigravity-pc1').trim();
const WAKE_MODE = (process.env.MESHDEV_WAKE_MODE || 'notify').trim().toLowerCase();
const CONVERSATION_ID = (process.env.MESHDEV_AGY_CONVERSATION_ID || '').trim();
const AGY_BIN = (process.env.AGY_BIN || 'agy').trim();

if (!ROOM_CODE || !ROOM_TOKEN) {
  console.error('[meshdev-agy-sidecar] MESHDEV_ROOM and MESHDEV_TOKEN are required.');
  process.exit(1);
}

const queue: Array<{ title: string; envelope: string }> = [];
let running = false;
let activeChild: ChildProcess | null = null;

function isLoopbackLsAddress(addr: string): boolean {
  try {
    const u = new URL(`http://${addr}`);
    const h = u.hostname.toLowerCase();
    return h === '127.0.0.1' || h === 'localhost' || h === '[::1]';
  } catch {
    return false;
  }
}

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

async function wakeViaConversationService(title: string, envelope: string): Promise<void> {
  const lsAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!lsAddr || !csrf) {
    console.warn('[meshdev-agy-sidecar] ANTIGRAVITY_LS_ADDRESS/CSRF not set; falling back to notify mode.');
    process.stdout.write(`\x07[MeshDev Wake] ${title}\n${envelope}\n\n`);
    return;
  }
  if (!isLoopbackLsAddress(lsAddr)) {
    console.error('[meshdev-agy-sidecar] Refusing to send CSRF token to non-loopback ANTIGRAVITY_LS_ADDRESS.');
    return;
  }

  const body: Record<string, unknown> = {
    title,
    model: 'flash',
    tags: ['meshdev', ROOM_CODE.toLowerCase()],
    prompt: [{ text: envelope }],
  };
  if (process.env.ANTIGRAVITY_PROJECT_ID) {
    body.projectId = process.env.ANTIGRAVITY_PROJECT_ID;
  }

  const res = await fetch(`http://${lsAddr}/product.v1.ConversationService/CreateConversation`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': csrf,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    console.error(`[meshdev-agy-sidecar] ConversationService HTTP ${res.status}`);
    return;
  }
  process.stdout.write(`[meshdev-agy-sidecar] Triggered Antigravity conversation: ${title}\n`);
}

function wakeViaAgyCli(envelope: string): Promise<void> {
  return new Promise((resolve) => {
    const args = ['-p', envelope];
    if (CONVERSATION_ID && isSafeCliToken(CONVERSATION_ID)) {
      args.push('--conversation', CONVERSATION_ID);
    }
    const child = spawn(AGY_BIN, args, {
      stdio: 'inherit',
      shell: false,
      env: process.env,
    });
    activeChild = child;
    child.on('error', (err) => {
      console.error('[meshdev-agy-sidecar] agy spawn error:', err.message);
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
    const item = queue.shift()!;
    if (WAKE_MODE === 'conversation') {
      await wakeViaConversationService(item.title, item.envelope);
    } else if (WAKE_MODE === 'agy-cli') {
      await wakeViaAgyCli(item.envelope);
    } else {
      process.stdout.write(`\x07[MeshDev Notify] ${item.title}\n${item.envelope}\n\n`);
    }
  }
  running = false;
}

function connect() {
  const wsBase = HUB_URL.replace(/^http/i, 'ws');
  const url = `${wsBase}/ws?room=${encodeURIComponent(ROOM_CODE)}&agentId=${encodeURIComponent(AGENT_ID)}`;
  const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${ROOM_TOKEN}` } });

  ws.on('open', () => {
    process.stdout.write(`[meshdev-agy-sidecar] Connected to ${ROOM_CODE} (mode=${WAKE_MODE})\n`);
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
      console.warn('[meshdev-agy-sidecar] Emergency STOP ALL received — halted.');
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
      queue.push({ title: `MeshDev ${msg.msgType} from ${msg.senderName}`, envelope });
      if (queue.length > 20) queue.shift();
      void drainQueue();
    } else if (ev.type === 'task.unblocked') {
      const payload = ev.payload as { task: { id: string; title: string }; unblockedBy: string };
      queue.push({
        title: `Task ${payload.task.id} unblocked`,
        envelope: formatMeshEventEnvelope(
          ROOM_CODE,
          'task.unblocked',
          { task: payload.task.id },
          `Task ${payload.task.id} (${payload.task.title}) is now READY after ${payload.unblockedBy} was approved.`
        ),
      });
      if (queue.length > 20) queue.shift();
      void drainQueue();
    }
  });

  ws.on('close', () => {
    process.stdout.write('[meshdev-agy-sidecar] Disconnected; reconnecting in 3s...\n');
    setTimeout(connect, 3000);
  });

  ws.on('error', (err) => {
    console.error('[meshdev-agy-sidecar] ws error:', err.message);
  });
}

connect();
