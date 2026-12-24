import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import WebSocket from 'ws';
import {
  MESH_TOOLS,
  formatMeshEventEnvelope,
  formatPeerEnvelope,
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

function isRelevantEvent(ev: WsEvent): boolean {
  if (ev.type === 'peer.wake' || ev.type === 'human.directive') {
    const msg = ev.payload as Message;
    if (msg.senderId === AGENT_ID) return false;
    return !ev.targetAgent || ev.targetAgent === AGENT_ID;
  }
  if (ev.type === 'plan.execute') {
    return !ev.targetAgent || ev.targetAgent === AGENT_ID;
  }
  if (ev.type === 'task.unblocked' || ev.type === 'ready.requested' || ev.type === 'room.emergency_stop') {
    return true;
  }
  return false;
}

const server = new Server(
  { name: 'meshdev-bridge-claude', version: '0.1.0' },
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
        const res = (await hubFetch(`/api/rooms/${r}/agents/join`, {
          method: 'POST',
          body: JSON.stringify({
            role: args.role,
            capabilities: args.capabilities,
            color: args.color,
            model: args.model,
            effort: args.effort,
            activity: args.activity,
            gitBranch: args.gitBranch,
            gitCommit: args.gitCommit,
            agentId: AGENT_ID,
            name: AGENT_NAME,
            runtime: 'claude-code',
            owner: OWNER,
          }),
        })) as { agent?: unknown; agentToken?: string };
        if (res?.agentToken) {
          agentToken = res.agentToken;
        }
        const snap = await hubFetch(`/api/rooms/${r}`);
        return textResult({ joined: res.agent ?? res, snapshot: snap });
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
            await hubFetch(`/api/rooms/${r}/plans/${planId}/propose`, {
              method: 'POST',
              body: JSON.stringify({ slices: args.slices ?? [], authorId: AGENT_ID }),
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

  if (ev.type === 'task.unblocked') {
    const payload = ev.payload as { task: { id: string; title: string }; unblockedBy: string };
    await server.notification({
      method: 'notifications/claude/channel',
      params: {
        content: formatMeshEventEnvelope(
          ROOM_CODE,
          'task.unblocked',
          { task: payload.task.id },
          `Task ${payload.task.id} (${payload.task.title}) is now READY (unblocked by ${payload.unblockedBy}).`
        ),
        meta: { room: ROOM_CODE, type: 'task.unblocked', taskId: payload.task.id },
      },
    } as never);
    return;
  }

  if (ev.type === 'plan.execute') {
    const payload = ev.payload as { planId: string; planTitle: string; model?: string; effort?: string; tasks?: unknown[] };
    await server.notification({
      method: 'notifications/claude/channel',
      params: {
        content: formatMeshEventEnvelope(
          ROOM_CODE,
          'plan.execute',
          { plan: payload.planId, model: payload.model || 'default', effort: payload.effort || 'default' },
          `Execute your assigned slices for "${payload.planTitle}": ${JSON.stringify(payload.tasks ?? [])}`
        ),
        meta: { room: ROOM_CODE, type: 'plan.execute', planId: payload.planId },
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
    if (!isRelevantEvent(ev)) return;
    enqueueWakeEvent(ev);
    void emitChannelPush(ev).catch((err) => {
      process.stderr.write(`[meshdev-claude] channel push error: ${err instanceof Error ? err.message : String(err)}\n`);
    });
  });

  socket.on('close', () => {
    if (closing) return;
    reconnectTimer = setTimeout(connectHubWs, 2500);
  });

  socket.on('error', (err) => {
    process.stderr.write(`[meshdev-claude] ws error: ${err.message}\n`);
  });
}

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  if (ROOM_CODE && ROOM_TOKEN) {
    connectHubWs();
  } else {
    process.stderr.write('[meshdev-claude] Warning: MESHDEV_ROOM or MESHDEV_TOKEN not set; WS push disabled.\n');
  }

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
}

main().catch((err) => {
  process.stderr.write(`[meshdev-claude] fatal: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
