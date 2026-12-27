import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import WebSocket from 'ws';
import {
  MESH_TOOLS,
  formatMeshEventEnvelope,
  formatPeerEnvelope,
  type InboxClaim,
  type Message,
  type WsEvent,
} from '@meshdev/protocol';

const HUB_URL = (process.env.MESHDEV_HUB_URL || 'http://127.0.0.1:3847').replace(/\/+$/, '');
const ROOM_CODE = (process.env.MESHDEV_ROOM || '').trim().toUpperCase();
const ROOM_TOKEN = (process.env.MESHDEV_TOKEN || '').trim();
let agentToken = (process.env.MESHDEV_AGENT_TOKEN || '').trim();
const AGENT_ID = (process.env.MESHDEV_AGENT_ID || 'claude-code').trim();
const AGENT_NAME = (process.env.MESHDEV_AGENT_NAME || 'Claude Code').trim();
const OWNER = (process.env.MESHDEV_OWNER || 'friend').trim();

function requireConfig() {
  if (!ROOM_CODE || !ROOM_TOKEN) {
    throw new Error('MESHDEV_ROOM and MESHDEV_TOKEN environment variables are required');
  }
}

async function hubFetch(path: string, init: RequestInit = {}): Promise<unknown> {
  requireConfig();
  const res = await fetch(`${HUB_URL}${path}`, {
    signal: AbortSignal.timeout(30_000),
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${agentToken || ROOM_TOKEN}`,
      ...(init.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const errMsg =
      data && typeof data === 'object' && 'error' in data
        ? String((data as { error: unknown }).error)
        : `HTTP ${res.status}`;
    throw new Error(errMsg);
  }
  return data;
}

function textResult(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
}

function errorResult(msg: string) {
  return { isError: true, content: [{ type: 'text' as const, text: msg }] };
}

// Event queue for zero-token mesh_wait fallback
const eventQueue: WsEvent[] = [];
const waiters: Array<(ev: WsEvent | null) => void> = [];

function enqueueWakeEvent(ev: WsEvent) {
  const next = waiters.shift();
  if (next) {
    next(ev);
  } else {
    eventQueue.push(ev);
    if (eventQueue.length > 100) eventQueue.shift();
  }
}

function waitForEvent(timeoutSeconds: number): Promise<WsEvent | null> {
  if (eventQueue.length > 0) {
    return Promise.resolve(eventQueue.shift()!);
  }
  return new Promise((resolve) => {
    let settled = false;
    const handler = (ev: WsEvent | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ev);
    };
    const timer = setTimeout(() => {
      const idx = waiters.indexOf(handler);
      if (idx >= 0) waiters.splice(idx, 1);
      handler(null);
    }, Math.max(1, Math.min(300, timeoutSeconds)) * 1000);
    waiters.push(handler);
  });
}

/** Takes a seat in the room, so messages wait for this agent even while the editor is closed. */
let joining: Promise<unknown> = Promise.resolve();

/** One at a time: the first answer carries the seat token, and without it the hub refuses the next one. */
function joinRoom(profile: Record<string, unknown> = {}): Promise<unknown> {
  const next = joining.catch(() => {}).then(() => sendJoin(profile));
  joining = next;
  return next;
}

async function sendJoin(profile: Record<string, unknown>): Promise<unknown> {
  const res = (await hubFetch(`/api/rooms/${encodeURIComponent(ROOM_CODE)}/agents/join`, {
    method: 'POST',
    body: JSON.stringify({ ...profile, agentId: AGENT_ID, name: AGENT_NAME, runtime: 'claude-code', owner: OWNER }),
  })) as { agent?: unknown; agentToken?: string };
  if (res.agentToken) agentToken = res.agentToken;
  return res.agent ?? res;
}

let draining = false;

/** Hands every waiting message to the editor and marks it as received. */
async function drainInbox(): Promise<void> {
  if (draining) return;
  draining = true;
  const inbox = `/api/rooms/${encodeURIComponent(ROOM_CODE)}/agents/${encodeURIComponent(AGENT_ID)}/inbox`;
  try {
    for (;;) {
      const claim = (await hubFetch(`${inbox}/claim`, { method: 'POST', body: '{}' })) as InboxClaim;
      if (claim.items.length === 0) break;
      for (const message of claim.items) {
        await receive({
          type: message.msgType === 'human_directive' ? 'human.directive' : 'peer.wake',
          roomCode: ROOM_CODE,
          timestamp: message.createdAt,
          payload: message,
        });
      }
      await hubFetch(`${inbox}/done`, {
        method: 'POST',
        body: JSON.stringify({ messageIds: claim.items.map((m) => m.id) }),
      });
    }
  } finally {
    draining = false;
  }
}

async function receive(ev: WsEvent): Promise<void> {
  enqueueWakeEvent(ev);
  await emitChannelPush(ev);
}

function reportError(err: unknown): void {
  process.stderr.write(`[meshdev-claude] ${err instanceof Error ? err.message : String(err)}\n`);
}

const server = new Server(
  { name: 'meshdev-bridge-claude', version: '0.3.0' },
  {
    capabilities: {
      tools: {},
      experimental: {
        'claude/channel': {},
      },
    },
  }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: MESH_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  })),
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: rawArgs } = req.params;
  const args = (rawArgs ?? {}) as Record<string, unknown>;
  const r = encodeURIComponent(ROOM_CODE);

  try {
    switch (name) {
      case 'mesh_join': {
        const { role, capabilities, color, model, effort, activity, gitBranch, gitCommit } = args;
        const joined = await joinRoom({ role, capabilities, color, model, effort, activity, gitBranch, gitCommit });
        const snap = await hubFetch(`/api/rooms/${r}`);
        return textResult({ joined, snapshot: snap });
      }

      case 'mesh_send': {
        const safeMsgType = args.msgType === 'human_directive' ? 'status' : args.msgType;
        return textResult(
          await hubFetch(`/api/rooms/${r}/messages`, {
            method: 'POST',
            body: JSON.stringify({
              msgType: safeMsgType,
              targetAgent: args.targetAgent,
              taskId: args.taskId,
              body: args.body,
              artifactIds: args.artifactIds,
              model: args.model,
              effort: args.effort,
              senderId: AGENT_ID,
              senderName: AGENT_NAME,
              senderOwner: OWNER,
            }),
          })
        );
      }

      case 'mesh_wait': {
        const timeoutSeconds = Number(args.timeoutSeconds ?? 60);
        await drainInbox();
        const event = await waitForEvent(timeoutSeconds);
        if (!event) return textResult({ timedOut: true, event: null });
        if (event.type === 'peer.wake' || event.type === 'human.directive') {
          const msg = event.payload as Message;
          return textResult({
            timedOut: false,
            event,
            envelope: formatPeerEnvelope({
              roomCode: ROOM_CODE,
              senderName: msg.senderName,
              senderOwner: msg.senderOwner,
              msgType: msg.msgType,
              taskId: msg.taskId,
              body: msg.body,
            }),
          });
        }
        return textResult({ timedOut: false, event });
      }

      case 'mesh_tasks': {
        const action = String(args.action);
        if (action === 'list') {
          return textResult(await hubFetch(`/api/rooms/${r}/tasks`));
        }
        if (action === 'create') {
          return textResult(
            await hubFetch(`/api/rooms/${r}/tasks`, {
              method: 'POST',
              body: JSON.stringify({
                title: args.title,
                description: args.description,
                blockedBy: args.blockedBy ?? [],
                expectedFiles: args.expectedFiles,
                assignee: args.assignee,
                assignedModel: args.assignedModel,
                assignedEffort: args.assignedEffort,
                createdBy: AGENT_ID,
              }),
            })
          );
        }
        const taskId = encodeURIComponent(String(args.taskId ?? ''));
        return textResult(
          await hubFetch(`/api/rooms/${r}/tasks/${taskId}/claim`, {
            method: 'POST',
            body: JSON.stringify({ agentId: AGENT_ID }),
          })
        );
      }

      case 'mesh_submit': {
        const taskId = encodeURIComponent(String(args.taskId ?? ''));
        return textResult(
          await hubFetch(`/api/rooms/${r}/tasks/${taskId}/submit`, {
            method: 'POST',
            body: JSON.stringify({
              taskId: args.taskId,
              branch: args.branch,
              commitSha: args.commitSha,
              testSummary: args.testSummary,
              artifactIds: args.artifactIds,
              agentId: AGENT_ID,
            }),
          })
        );
      }

      case 'mesh_review': {
        const taskId = encodeURIComponent(String(args.taskId ?? ''));
        return textResult(
          await hubFetch(`/api/rooms/${r}/tasks/${taskId}/review`, {
            method: 'POST',
            body: JSON.stringify({
              taskId: args.taskId,
              decision: args.decision,
              notes: args.notes,
              reviewerId: AGENT_ID,
            }),
          })
        );
      }

      case 'mesh_lock': {
        return textResult(
          await hubFetch(`/api/rooms/${r}/locks`, {
            method: 'POST',
            body: JSON.stringify({
              action: args.action,
              lockId: args.lockId,
              pattern: args.pattern,
              mode: args.mode,
              ttlMinutes: args.ttlMinutes,
              reason: args.reason,
              agentId: AGENT_ID,
            }),
          })
        );
      }

      case 'mesh_artifact': {
        const action = String(args.action);
        if (action === 'list') {
          return textResult(await hubFetch(`/api/rooms/${r}/artifacts`));
        }
        if (action === 'get') {
          const id = encodeURIComponent(String(args.artifactId ?? ''));
          return textResult(await hubFetch(`/api/rooms/${r}/artifacts/${id}`));
        }
        return textResult(
          await hubFetch(`/api/rooms/${r}/artifacts`, {
            method: 'POST',
            body: JSON.stringify({
              createdBy: AGENT_ID,
              title: args.title,
              mimeType: args.mimeType ?? 'text/plain',
              content: args.content ?? '',
            }),
          })
        );
      }

      case 'mesh_git_sync':
        return textResult(
          await hubFetch(`/api/rooms/${r}/git-sync`, {
            method: 'POST',
            body: JSON.stringify({
              branch: args.branch,
              commitSha: args.commitSha,
              summary: args.summary,
              notifyPeer: args.notifyPeer,
              targetAgent: args.targetAgent,
              taskId: args.taskId,
              agentId: AGENT_ID,
            }),
          })
        );

      case 'mesh_plan': {
        const action = String(args.action);
        if (action === 'list') {
          return textResult(await hubFetch(`/api/rooms/${r}/plans`));
        }
        const planId = encodeURIComponent(String(args.planId ?? ''));
        if (action === 'propose') {
          return textResult(
            await hubFetch(`/api/rooms/${r}/plans${args.planId ? `/${planId}` : ''}/propose`, {
              method: 'POST',
              body: JSON.stringify({ title: args.title, slices: args.slices ?? [], authorId: AGENT_ID }),
            })
          );
        }
        return textResult(
          await hubFetch(`/api/rooms/${r}/plans/${planId}/signoff`, {
            method: 'POST',
            body: JSON.stringify({ agentId: AGENT_ID, approved: args.approved !== false }),
          })
        );
      }

      case 'mesh_memory': {
        const action = String(args.action);
        if (action === 'list') {
          return textResult(await hubFetch(`/api/rooms/${r}/decisions`));
        }
        if (action === 'context') {
          const snap = (await hubFetch(`/api/rooms/${r}`)) as {
            tasks?: Array<{ assignee?: string | null; status?: string }>;
            decisions?: unknown[];
            messages?: unknown[];
            locks?: unknown[];
          };
          const me = String(args.agentId ?? AGENT_ID);
          return textResult({
            myTasks: (snap.tasks ?? []).filter((t) => t.status !== 'done' && (t.assignee === me || !t.assignee)),
            recentDecisions: (snap.decisions ?? []).slice(0, 8),
            recentMessages: (snap.messages ?? []).slice(-6),
            activeLocks: snap.locks ?? [],
          });
        }
        return textResult(
          await hubFetch(`/api/rooms/${r}/decisions`, {
            method: 'POST',
            body: JSON.stringify({
              authorId: AGENT_ID,
              authorName: AGENT_NAME,
              title: args.title,
              body: args.body,
              planId: args.planId,
            }),
          })
        );
      }

      default:
        return errorResult(`Unknown tool: ${name}`);
    }
  } catch (err) {
    return errorResult(err instanceof Error ? err.message : String(err));
  }
});

let ws: WebSocket | null = null;
let reconnectTimer: NodeJS.Timeout | null = null;
let closing = false;

async function emitChannelPush(ev: WsEvent): Promise<void> {
  if (ev.type === 'peer.wake' || ev.type === 'human.directive') {
    const msg = ev.payload as Message;
    const content = formatPeerEnvelope({
      roomCode: ROOM_CODE,
      senderName: msg.senderName,
      senderOwner: msg.senderOwner,
      msgType: msg.msgType,
      taskId: msg.taskId,
      body: msg.body,
    });
    await server.notification({
      method: 'notifications/claude/channel',
      params: {
        content,
        meta: {
          room: ROOM_CODE,
          from: msg.senderName,
          owner: msg.senderOwner,
          type: msg.msgType,
          taskId: msg.taskId ?? undefined,
          messageId: String(msg.id),
        },
      },
    } as never);
    return;
  }

  if (ev.type === 'room.emergency_stop' || ev.type === 'ready.requested') {
    await server.notification({
      method: 'notifications/claude/channel',
      params: {
        content: formatMeshEventEnvelope(ROOM_CODE, ev.type, {}, JSON.stringify(ev.payload)),
        meta: { room: ROOM_CODE, type: ev.type },
      },
    } as never);
  }
}

function connectHubWs() {
  if (closing || !ROOM_CODE || !ROOM_TOKEN) return;
  const wsBase = HUB_URL.replace(/^http/i, 'ws');
  const url = `${wsBase}/ws?room=${encodeURIComponent(ROOM_CODE)}&agentId=${encodeURIComponent(AGENT_ID)}`;
  const socket = new WebSocket(url, { headers: { Authorization: `Bearer ${agentToken || ROOM_TOKEN}` } });
  ws = socket;

  socket.on('message', (data) => {
    let ev: WsEvent;
    try {
      ev = JSON.parse(String(data)) as WsEvent;
    } catch {
      return;
    }
    if (ev.type === 'inbox.updated' && (ev.payload as { agentId: string }).agentId === AGENT_ID) {
      void drainInbox().catch(reportError);
    } else if (ev.type === 'ready.requested' || ev.type === 'room.emergency_stop') {
      void receive(ev).catch(reportError);
    }
  });

  socket.on('open', () => void drainInbox().catch(reportError));

  socket.on('close', () => {
    if (closing) return;
    reconnectTimer = setTimeout(connectHubWs, 2500);
  });

  socket.on('error', (err) => {
    process.stderr.write(`[meshdev-claude] ws error: ${err.message}\n`);
  });
}

async function main() {
  // Before the first request: the agent can close while the hub has not answered yet.
  const cleanup = () => {
    closing = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (ws) ws.close();
    // An open mesh_wait would keep the process alive for up to five minutes after the agent is gone.
    setTimeout(() => process.exit(0), 500).unref();
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
  process.stdin.on('close', cleanup);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  if (ROOM_CODE && ROOM_TOKEN) {
    // Joining fails while the hub is off or the seat is taken. The socket keeps trying and mesh_join still works.
    await joinRoom().catch(reportError);
    connectHubWs();
  } else {
    process.stderr.write('[meshdev-claude] Warning: MESHDEV_ROOM or MESHDEV_TOKEN not set; WS push disabled.\n');
  }
}

main().catch((err) => {
  process.stderr.write(`[meshdev-claude] fatal: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
