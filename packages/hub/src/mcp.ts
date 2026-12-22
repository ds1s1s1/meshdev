import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  MESH_TOOLS,
  MeshArtifactInputSchema,
  MeshGitSyncInputSchema,
  MeshJoinInputSchema,
  MeshLockInputSchema,
  MeshMemoryInputSchema,
  MeshPlanInputSchema,
  MeshReviewInputSchema,
  MeshSendInputSchema,
  MeshSubmitInputSchema,
  MeshTasksInputSchema,
  MeshWaitInputSchema,
  formatPeerEnvelope,
  type Message,
  type WsEvent,
} from '@meshdev/protocol';
import { sanitizeRoomForClient, type AuthContext, type MeshEngine } from './engine.js';

function textResult(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
}

/** The runner joins the room and delivers messages itself. */
const RUNNER_HANDLES: ReadonlySet<string> = new Set(['mesh_join', 'mesh_wait']);
const IDENTITY_FIELDS = ['agentId', 'senderId', 'reviewerId'] as const;

function withoutIdentity(schema: Record<string, unknown>): Record<string, unknown> {
  const properties = { ...(schema.properties as Record<string, unknown>) };
  for (const field of IDENTITY_FIELDS) delete properties[field];
  const required = ((schema.required as string[] | undefined) ?? []).filter((f) => f in properties);
  return { ...schema, properties, required };
}

function errorResult(message: string) {
  return { isError: true, content: [{ type: 'text' as const, text: message }] };
}

function waitForAgentEvent(
  engine: MeshEngine,
  roomCode: string,
  agentId: string,
  timeoutSeconds: number,
  signal?: AbortSignal
): Promise<WsEvent | null> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(null);
      return;
    }
    let done = false;
    const finish = (ev: WsEvent | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      engine.off('event', onEvent);
      signal?.removeEventListener('abort', onAbort);
      resolve(ev);
    };

    const onAbort = () => finish(null);

    const onEvent = (ev: WsEvent) => {
      if (ev.roomCode !== roomCode) return;
      if (ev.type === 'peer.wake' || ev.type === 'human.directive') {
        if ((ev.payload as Message).recipients.includes(agentId)) finish(ev);
      } else if (ev.type === 'ready.requested' || ev.type === 'room.emergency_stop') {
        finish(ev);
      }
    };

    const timer = setTimeout(() => finish(null), Math.max(1, timeoutSeconds) * 1000);
    engine.on('event', onEvent);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function createHubMcpServer(
  engine: MeshEngine,
  roomCode: string,
  auth: AuthContext = { role: 'operator', agentId: null },
  abortSignal?: AbortSignal
): Server {
  const code = roomCode.toUpperCase();
  const assertActor = (claimedAgentId: string, field = 'agentId') => {
    if (auth.role === 'operator') return;
    if (auth.role !== 'agent' || !auth.agentId) {
      throw new Error('Forbidden: call mesh_join first and reconnect with your agentToken');
    }
    if (claimedAgentId !== auth.agentId) {
      throw new Error(`Forbidden: ${field} "${claimedAgentId}" does not match authenticated agent "${auth.agentId}"`);
    }
  };
  const boundId = auth.role === 'agent' ? auth.agentId : null;
  const managed = boundId !== null && engine.isManagedAgent(code, boundId);
  const server = new Server(
    { name: 'meshdev-hub', version: '0.2.0' },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: MESH_TOOLS.filter((t) => !managed || !RUNNER_HANDLES.has(t.name)).map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: boundId ? withoutIdentity(t.inputSchema) : t.inputSchema,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: rawArgs } = req.params;
    const args = { ...(rawArgs ?? {}) } as Record<string, unknown>;
    // The token already says who is calling, so an agent does not have to.
    if (boundId) for (const field of IDENTITY_FIELDS) args[field] ??= boundId;

    try {
      switch (name) {
        case 'mesh_join': {
          const parsed = MeshJoinInputSchema.parse(args);
          const { agent, agentToken } = engine.joinAgentWithToken(code, parsed, auth);
          const snap = engine.getRoomSnapshot(code);
          return textResult({
            agent,
            agentToken,
            room: sanitizeRoomForClient(snap.room),
            agents: snap.agents,
            openTasks: snap.tasks.filter((t) => t.status !== 'done'),
            activePlans: snap.plans.filter((p) => p.status !== 'completed'),
            activeLocks: snap.locks,
            recentDecisions: snap.decisions.slice(0, 6),
            recentMessages: snap.messages.slice(-10),
          });
        }

        case 'mesh_send': {
          const parsed = MeshSendInputSchema.parse(args);
          if (parsed.msgType === 'human_directive' && auth.role !== 'operator') {
            return errorResult('Forbidden: operator token required to send human_directive');
          }
          if (parsed.msgType !== 'human_directive') assertActor(parsed.senderId, 'senderId');
          const sent = engine.sendMessage(code, parsed);
          if (managed) {
            const { recipients } = sent.message;
            return textResult({
              sent: true,
              deliveredTo: recipients,
              ...(recipients.length > 0 && !sent.wakeEmitted
                ? { note: 'Held: the room is paused or agents reached their replies limit. It is delivered when a person continues.' }
                : {}),
            });
          }
          return textResult({ ...sent, room: sanitizeRoomForClient(sent.room) });
        }

        case 'mesh_wait': {
          const parsed = MeshWaitInputSchema.parse(args);
          assertActor(parsed.agentId);
          const takeWaiting = () => {
            const claim = engine.claimInbox(code, parsed.agentId);
            if (!claim.prompt) return null;
            engine.finishInbox(code, parsed.agentId, { messageIds: claim.items.map((m) => m.id), outcome: 'done' });
            return textResult({ timedOut: false, event: null, messages: claim.items, prompt: claim.prompt });
          };
          const waiting = takeWaiting();
          if (waiting) return waiting;
          const event = await waitForAgentEvent(engine, code, parsed.agentId, parsed.timeoutSeconds, abortSignal);
          if (!event) return textResult({ timedOut: true, event: null });
          if (event.type === 'peer.wake' || event.type === 'human.directive') {
            const msg = event.payload as Message;
            engine.claimInbox(code, parsed.agentId);
            engine.finishInbox(code, parsed.agentId, { messageIds: [msg.id], outcome: 'done' });
            return textResult({
              timedOut: false,
              event,
              envelope: formatPeerEnvelope({
                roomCode: code,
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
          const parsed = MeshTasksInputSchema.parse(args);
          if (parsed.action === 'list') return textResult({ tasks: engine.listTasks(code) });
          if (parsed.action === 'create') {
            if (auth.role === 'join') return errorResult('Forbidden: agentToken or operator token required');
            if (!parsed.title) return errorResult('title is required for action=create');
            return textResult({
              task: engine.createTask(code, {
                title: parsed.title,
                description: parsed.description,
                blockedBy: parsed.blockedBy,
                expectedFiles: parsed.expectedFiles,
                assignee: parsed.assignee,
                assignedModel: parsed.assignedModel,
                assignedEffort: parsed.assignedEffort,
                createdBy: auth.role === 'agent' ? auth.agentId! : parsed.agentId,
              }),
            });
          }
          if (!parsed.taskId || !parsed.agentId) {
            return errorResult('taskId and agentId are required for action=claim');
          }
          assertActor(parsed.agentId);
          return textResult({ task: engine.claimTask(code, parsed.taskId, parsed.agentId) });
        }

        case 'mesh_submit': {
          const parsed = MeshSubmitInputSchema.parse(args);
          assertActor(parsed.agentId);
          return textResult(engine.submitTask(code, parsed));
        }

        case 'mesh_review': {
          const parsed = MeshReviewInputSchema.parse(args);
          assertActor(parsed.reviewerId, 'reviewerId');
          return textResult(engine.reviewTask(code, parsed));
        }

        case 'mesh_lock': {
          const parsed = MeshLockInputSchema.parse(args);
          if (parsed.action === 'list') return textResult({ locks: engine.listLocks(code) });
          if (!parsed.agentId) return errorResult('agentId is required for lock mutations');
          assertActor(parsed.agentId);
          if (parsed.action === 'acquire') {
            if (!parsed.pattern) return errorResult('pattern is required for action=acquire');
            return textResult({
              lock: engine.acquireLock(code, {
                agentId: parsed.agentId,
                pattern: parsed.pattern,
                mode: parsed.mode,
                ttlMinutes: parsed.ttlMinutes,
                reason: parsed.reason,
              }),
            });
          }
          if (parsed.action === 'renew') {
            if (!parsed.lockId) return errorResult('lockId is required for action=renew');
            return textResult({
              lock: engine.renewLock(code, parsed.lockId, parsed.agentId, parsed.ttlMinutes),
            });
          }
          if (!parsed.lockId) return errorResult('lockId is required for action=release');
          return textResult({ released: engine.releaseLock(code, parsed.lockId, parsed.agentId) });
        }

        case 'mesh_artifact': {
          const parsed = MeshArtifactInputSchema.parse(args);
          if (parsed.action === 'list') return textResult({ artifacts: engine.listArtifacts(code) });
          if (parsed.action === 'get') {
            if (!parsed.artifactId) return errorResult('artifactId is required for action=get');
            return textResult({ artifact: engine.getArtifact(code, parsed.artifactId) });
          }
          if (!parsed.agentId || !parsed.title || parsed.content === undefined) {
            return errorResult('agentId, title, and content are required for action=put');
          }
          assertActor(parsed.agentId);
          return textResult({
            artifact: engine.putArtifact(code, {
              createdBy: parsed.agentId,
              title: parsed.title,
              mimeType: parsed.mimeType,
              content: parsed.content,
            }),
          });
        }

        case 'mesh_git_sync': {
          const parsed = MeshGitSyncInputSchema.parse(args);
          assertActor(parsed.agentId);
          return textResult(engine.recordGitSync(code, parsed));
        }

        case 'mesh_plan': {
          const parsed = MeshPlanInputSchema.parse(args);
          if (parsed.action === 'list') return textResult({ plans: engine.listPlans(code) });
          if (parsed.action === 'propose') {
            if (!parsed.slices?.length) return errorResult('slices array is required for action=propose');
            if (auth.role !== 'operator') assertActor(parsed.agentId ?? '');
            const authorId = boundId ?? parsed.agentId ?? 'squad';
            if (!parsed.planId && !parsed.title) return errorResult('title is required for a new plan');
            const plan = parsed.planId
              ? engine.proposePlan(code, parsed.planId, parsed.slices, authorId)
              : engine.proposeNewPlan(code, { title: parsed.title!, slices: parsed.slices, authorId });
            if (engine.getRoom(code).humanGates.beforeExecute) {
              return textResult({ plan, next: 'Waiting for the user to approve. End your turn.' });
            }
            engine.approvePlan(code, plan.id, { authorName: 'MeshDev' });
            return textResult({ ...engine.executePlan(code, plan.id), next: 'Started. Tasks reach their owners by themselves.' });
          }
          if (!parsed.planId) return errorResult('planId is required');
          if (!parsed.agentId) return errorResult('agentId is required for action=signoff');
          assertActor(parsed.agentId);
          return textResult({
            plan: engine.signOffPlan(code, parsed.planId, parsed.agentId, parsed.approved !== false),
          });
        }

        case 'mesh_memory': {
          const parsed = MeshMemoryInputSchema.parse(args);
          if (parsed.action === 'list') return textResult({ decisions: engine.listDecisions(code) });
          if (parsed.action === 'context') {
            if (!parsed.agentId) return errorResult('agentId is required for action=context');
            return textResult(engine.getCompactAgentContext(code, parsed.agentId));
          }
          if (!parsed.title || !parsed.body) return errorResult('title and body are required for action=add');
          if (auth.role !== 'operator') assertActor(parsed.agentId ?? '');
          return textResult({
            decision: engine.addDecision(code, {
              authorId: auth.role === 'agent' ? auth.agentId! : (parsed.agentId ?? 'agent'),
              authorName: auth.role === 'agent' ? auth.agentId! : (parsed.agentId ?? 'agent'),
              title: parsed.title,
              body: parsed.body,
              planId: parsed.planId,
            }),
          });
        }

        default:
          return errorResult(`Unknown tool: ${name}`);
      }
    } catch (err) {
      return errorResult(err instanceof Error ? err.message : String(err));
    }
  });

  return server;
}
