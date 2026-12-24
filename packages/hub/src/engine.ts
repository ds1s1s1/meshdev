import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { DatabaseSync } from 'node:sqlite';
import {
  ACTIONABLE_MESSAGE_TYPES,
  SQUAD_COLORS,
  isSafeCliToken,
  normalizeRepoPath,
  pathsOverlap,
  type AgentCard,
  type Artifact,
  type ArtifactSummary,
  type DecisionEntry,
  type FileLock,
  type HumanGates,
  type LockMode,
  type MeshGitSyncInput,
  type MeshJoinInput,
  type MeshSendInput,
  type MeshSubmitInput,
  type Message,
  type Plan,
  type PlanSlice,
  type Room,
  type RoomMode,
  type RoomSnapshot,
  type RoomStatus,
  type Task,
  type TaskStatus,
  type WebhookType,
  type WsEvent,
  type WsEventType,
} from '@meshdev/protocol';
import { generateRoomCode, generateSecret, verifyToken } from './auth.js';
import { sendRoomWebhook } from './webhooks.js';

export class MeshError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400
  ) {
    super(message);
    this.name = 'MeshError';
  }
}

const MAX_ARTIFACT_BYTES = 1_500_000;

function nowIso(): string {
  return new Date().toISOString();
}

function parseJsonArray<T = string>(value: unknown): T[] {
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function parseJsonObject<T extends Record<string, unknown>>(value: unknown, fallback: T): T {
  if (typeof value !== 'string') return fallback;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

function sanitizeFtsQuery(raw: string): string {
  const tokens = raw
    .slice(0, 200)
    .trim()
    .split(/[^\p{L}\p{N}_-]+/u)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  const unique = [...new Set(tokens)].slice(0, 12);
  if (unique.length === 0) return '';
  return unique.map((t) => `"${t.replace(/"/g, '""')}"*`).join(' AND ');
}

export function sanitizeRoomForClient(room: Room): Room {
  let maskedWebhook: string | null = null;
  if (room.webhookUrl) {
    try {
      const u = new URL(room.webhookUrl);
      maskedWebhook = `${u.protocol}//${u.host}/***`;
    } catch {
      maskedWebhook = '***';
    }
  }
  const maskedChat = room.telegramChatId
    ? room.telegramChatId.length <= 4
      ? '***'
      : `***${room.telegramChatId.slice(-3)}`
    : null;
  return { ...room, webhookUrl: maskedWebhook, telegramChatId: maskedChat };
}

function isMaskedSecretSentinel(value: unknown): boolean {
  return typeof value === 'string' && value.includes('***');
}

function mapRoomRow(row: Record<string, unknown>): Room {
  const defaultGates: HumanGates = {
    beforeExecute: true,
    beforeMerge: true,
    beforeDestructive: true,
  };
  const gates = parseJsonObject<HumanGates>(row.human_gates_json, defaultGates);
  return {
    code: String(row.code),
    name: String(row.name),
    mode: String(row.mode) as RoomMode,
    status: String(row.status) as RoomStatus,
    turnBudget: Number(row.turn_budget),
    turnsUsed: Number(row.turns_used),
    ecoMode: Boolean(row.eco_mode),
    emergencyStopped: Boolean(row.emergency_stopped),
    humanGates: {
      beforeExecute: gates.beforeExecute !== false,
      beforeMerge: gates.beforeMerge !== false,
      beforeDestructive: gates.beforeDestructive !== false,
    },
    webhookUrl: row.webhook_url ? String(row.webhook_url) : null,
    webhookType: (row.webhook_type ? String(row.webhook_type) : 'none') as WebhookType,
    telegramChatId: row.telegram_chat_id ? String(row.telegram_chat_id) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapAgentRow(row: Record<string, unknown>): AgentCard {
  return {
    agentId: String(row.agent_id),
    name: String(row.name),
    runtime: String(row.runtime) as AgentCard['runtime'],
    owner: String(row.owner),
    role: String(row.role) as AgentCard['role'],
    capabilities: parseJsonArray<string>(row.capabilities_json),
    color: row.color ? String(row.color) : '#5EA6FF',
    isLead: Boolean(row.is_lead),
    activity: row.activity ? String(row.activity) : 'idle',
    ready: Boolean(row.ready),
    model: row.model ? String(row.model) : undefined,
    effort: row.effort ? String(row.effort) : undefined,
    turnsUsed: Number(row.turns_used ?? 0),
    turnBudget: Number(row.turn_budget ?? 0),
    cooldownUntil: row.cooldown_until ? String(row.cooldown_until) : null,
    gitBranch: row.git_branch ? String(row.git_branch) : undefined,
    gitCommit: row.git_commit ? String(row.git_commit) : undefined,
    status: String(row.status) as AgentCard['status'],
    lastSeenAt: String(row.last_seen_at),
  };
}

function mapMessageRow(row: Record<string, unknown>): Message {
  return {
    id: Number(row.id),
    roomCode: String(row.room_code),
    senderId: String(row.sender_id),
    senderName: String(row.sender_name),
    senderOwner: String(row.sender_owner),
    targetAgent: row.target_agent ? String(row.target_agent) : null,
    msgType: String(row.msg_type) as Message['msgType'],
    taskId: row.task_id ? String(row.task_id) : null,
    body: String(row.body),
    artifactIds: parseJsonArray<string>(row.artifact_ids_json),
    model: row.model ? String(row.model) : null,
    effort: row.effort ? String(row.effort) : null,
    createdAt: String(row.created_at),
  };
}

function mapTaskRow(row: Record<string, unknown>): Task {
  return {
    roomCode: String(row.room_code),
    id: String(row.id),
    title: String(row.title),
    description: String(row.description),
    status: String(row.status) as TaskStatus,
    assignee: row.assignee ? String(row.assignee) : null,
    blockedBy: parseJsonArray<string>(row.blocked_by_json),
    expectedFiles: parseJsonArray<string>(row.expected_files_json),
    assignedModel: row.assigned_model ? String(row.assigned_model) : null,
    assignedEffort: row.assigned_effort ? String(row.assigned_effort) : null,
    suggestedReviewer: row.suggested_reviewer ? String(row.suggested_reviewer) : null,
    planId: row.plan_id ? String(row.plan_id) : null,
    branch: row.branch ? String(row.branch) : null,
    commitSha: row.commit_sha ? String(row.commit_sha) : null,
    testSummary: row.test_summary ? String(row.test_summary) : null,
    artifactIds: parseJsonArray<string>(row.artifact_ids_json),
    reviewer: row.reviewer ? String(row.reviewer) : null,
    reviewNotes: row.review_notes ? String(row.review_notes) : null,
    mergedAt: row.merged_at ? String(row.merged_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapLockRow(row: Record<string, unknown>): FileLock {
  return {
    id: String(row.id),
    roomCode: String(row.room_code),
    agentId: String(row.agent_id),
    pattern: String(row.pattern),
    mode: String(row.mode) as LockMode,
    reason: String(row.reason),
    createdAt: String(row.created_at),
    expiresAt: String(row.expires_at),
  };
}

function mapArtifactRow(row: Record<string, unknown>): Artifact {
  return {
    id: String(row.id),
    roomCode: String(row.room_code),
    createdBy: String(row.created_by),
    title: String(row.title),
    mimeType: String(row.mime_type),
    content: String(row.content),
    createdAt: String(row.created_at),
  };
}

function mapPlanRow(row: Record<string, unknown>): Plan {
  return {
    id: String(row.id),
    roomCode: String(row.room_code),
    title: String(row.title),
    requestBody: String(row.request_body),
    template: row.template ? String(row.template) : null,
    status: String(row.status) as Plan['status'],
    slices: parseJsonArray<PlanSlice>(row.slices_json),
    signOffs: parseJsonObject<Record<string, boolean>>(row.sign_offs_json, {}),
    revisionNotes: parseJsonArray<{ author: string; note: string; at: string }>(row.revision_notes_json),
    createdBy: String(row.created_by),
    artifactIds: parseJsonArray<string>(row.artifact_ids_json),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapDecisionRow(row: Record<string, unknown>): DecisionEntry {
  return {
    id: String(row.id),
    roomCode: String(row.room_code),
    authorId: String(row.author_id),
    authorName: String(row.author_name),
    title: String(row.title),
    body: String(row.body),
    planId: row.plan_id ? String(row.plan_id) : null,
    createdAt: String(row.created_at),
  };
}

export type AuthRole = 'operator' | 'agent' | 'join';

export interface AuthContext {
  role: AuthRole;
  agentId: string | null;
}

export interface CreateRoomOptions {
  code?: string;
  name?: string;
  secret?: string;
  operatorSecret?: string;
  mode?: RoomMode;
  turnBudget?: number;
}

function parseRepoPath(input: string): string {
  try {
    return normalizeRepoPath(input);
  } catch (err) {
    throw new MeshError(err instanceof Error ? err.message : String(err), 400);
  }
}

export class MeshEngine extends EventEmitter {
  constructor(private readonly db: DatabaseSync) {
    super();
    this.setMaxListeners(100);
  }

  private emitWs<T>(
    roomCode: string,
    type: WsEventType,
    payload: T,
    targetAgent?: string | null
  ): WsEvent<T> {
    const event: WsEvent<T> = {
      type,
      roomCode,
      timestamp: nowIso(),
      targetAgent: targetAgent ?? null,
      payload,
    };
    this.emit('event', event);
    return event;
  }

  listRooms(): Room[] {
    const rows = this.db.prepare('SELECT * FROM rooms ORDER BY updated_at DESC').all();
    return rows.map(mapRoomRow);
  }

  createRoom(opts: CreateRoomOptions = {}): { room: Room; secret: string; operatorSecret: string } {
    const code = (opts.code || generateRoomCode()).toUpperCase();
    const existing = this.db.prepare('SELECT code FROM rooms WHERE code = ?').get(code);
    if (existing) {
      throw new MeshError(`Room "${code}" already exists`, 409);
    }
    const name = (opts.name || `Room ${code}`).trim();
    const secret = opts.secret || generateSecret();
    const operatorSecret = opts.operatorSecret || generateSecret();
    const mode: RoomMode = opts.mode || 'plan';
    const turnBudget = typeof opts.turnBudget === 'number' ? Math.max(0, Math.floor(opts.turnBudget)) : 8;
    const ts = nowIso();

    this.db
      .prepare(
        `INSERT INTO rooms (code, name, secret, operator_secret, mode, status, turn_budget, turns_used, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, 0, ?, ?)`
      )
      .run(code, name, secret, operatorSecret, mode, turnBudget, ts, ts);

    const room = this.getRoom(code);
    this.emitWs(code, 'room.updated', room);
    return { room, secret, operatorSecret };
  }

  getRoomSecret(roomCode: string): string | null {
    const row = this.db.prepare('SELECT secret FROM rooms WHERE code = ?').get(roomCode.toUpperCase());
    return row ? String(row.secret) : null;
  }

  getRoomAuthSecrets(roomCode: string): { secret: string; operatorSecret: string } | null {
    const code = roomCode.toUpperCase();
    const row = this.db.prepare('SELECT secret, operator_secret FROM rooms WHERE code = ?').get(code);
    if (!row) return null;
    let operatorSecret = row.operator_secret ? String(row.operator_secret) : '';
    if (!operatorSecret) {
      // Lazily mint a distinct operatorSecret for legacy rooms so shared room secrets stay downgraded to join scope.
      operatorSecret = generateSecret();
      this.db.prepare('UPDATE rooms SET operator_secret = ? WHERE code = ?').run(operatorSecret, code);
    }
    return { secret: String(row.secret), operatorSecret };
  }

  findAgentByToken(roomCode: string, token: string): string | null {
    if (!token) return null;
    const rows = this.db
      .prepare('SELECT agent_id, agent_token FROM agents WHERE room_code = ? AND agent_token IS NOT NULL')
      .all(roomCode.toUpperCase());
    for (const r of rows) {
      if (r.agent_token && verifyToken(token, String(r.agent_token))) {
        return String(r.agent_id);
      }
    }
    return null;
  }

  getRoom(roomCode: string): Room {
    const row = this.db.prepare('SELECT * FROM rooms WHERE code = ?').get(roomCode.toUpperCase());
    if (!row) {
      throw new MeshError(`Room "${roomCode}" not found`, 404);
    }
    return mapRoomRow(row);
  }

  getRoomSnapshot(roomCode: string): RoomSnapshot {
    const code = roomCode.toUpperCase();
    this.pruneExpiredLocks(code);
    return {
      room: this.getRoom(code),
      agents: this.listAgents(code),
      messages: this.listMessages(code, 250),
      tasks: this.listTasks(code).slice(-200),
      locks: this.listLocks(code),
      artifacts: this.listArtifacts(code).slice(0, 100),
      plans: this.listPlans(code).slice(0, 50),
      decisions: this.listDecisions(code).slice(0, 100),
    };
  }

  getMessageStats(roomCode: string): { totalMessages: number; bySender: Map<string, number>; byModel: Record<string, number> } {
    const code = roomCode.toUpperCase();
    const totalRow = this.db.prepare('SELECT COUNT(*) as cnt FROM messages WHERE room_code = ?').get(code);
    const senderRows = this.db
      .prepare('SELECT sender_id, COUNT(*) as cnt FROM messages WHERE room_code = ? GROUP BY sender_id')
      .all(code);
    const modelRows = this.db
      .prepare('SELECT model, effort, COUNT(*) as cnt FROM messages WHERE room_code = ? AND model IS NOT NULL GROUP BY model, effort')
      .all(code);
    const bySender = new Map<string, number>();
    for (const r of senderRows) bySender.set(String(r.sender_id), Number(r.cnt));
    const byModel: Record<string, number> = {};
    for (const r of modelRows) {
      const m = String(r.model);
      const ef = r.effort ? String(r.effort) : '';
      byModel[ef ? `${m} (${ef})` : m] = Number(r.cnt);
    }
    return { totalMessages: Number(totalRow?.cnt ?? 0), bySender, byModel };
  }

  getTaskAndDecisionStats(roomCode: string): {
    totalTasks: number;
    tasksDone: number;
    tasksMerged: number;
    totalDecisions: number;
    doneByAssignee: Map<string, number>;
    reviewsByReviewer: Map<string, number>;
    doneByModel: Record<string, number>;
  } {
    const code = roomCode.toUpperCase();
    const totals = this.db
      .prepare(
        `SELECT COUNT(*) as total,
                SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) as done_cnt,
                SUM(CASE WHEN merged_at IS NOT NULL THEN 1 ELSE 0 END) as merged_cnt
         FROM tasks WHERE room_code = ?`
      )
      .get(code);
    const decTotal = this.db.prepare('SELECT COUNT(*) as cnt FROM decisions WHERE room_code = ?').get(code);
    const assigneeRows = this.db
      .prepare("SELECT assignee, COUNT(*) as cnt FROM tasks WHERE room_code = ? AND status = 'done' AND assignee IS NOT NULL GROUP BY assignee")
      .all(code);
    const reviewerRows = this.db
      .prepare('SELECT reviewer, COUNT(*) as cnt FROM tasks WHERE room_code = ? AND reviewer IS NOT NULL GROUP BY reviewer')
      .all(code);
    const modelRows = this.db
      .prepare(
        "SELECT assigned_model, assigned_effort, COUNT(*) as cnt FROM tasks WHERE room_code = ? AND status = 'done' AND assigned_model IS NOT NULL GROUP BY assigned_model, assigned_effort"
      )
      .all(code);
    const doneByAssignee = new Map<string, number>();
    for (const r of assigneeRows) doneByAssignee.set(String(r.assignee), Number(r.cnt));
    const reviewsByReviewer = new Map<string, number>();
    for (const r of reviewerRows) reviewsByReviewer.set(String(r.reviewer), Number(r.cnt));
    const doneByModel: Record<string, number> = {};
    for (const r of modelRows) {
      const m = String(r.assigned_model);
      const ef = r.assigned_effort ? String(r.assigned_effort) : '';
      doneByModel[ef ? `${m} (${ef})` : m] = Number(r.cnt);
    }
    return {
      totalTasks: Number(totals?.total ?? 0),
      tasksDone: Number(totals?.done_cnt ?? 0),
      tasksMerged: Number(totals?.merged_cnt ?? 0),
      totalDecisions: Number(decTotal?.cnt ?? 0),
      doneByAssignee,
      reviewsByReviewer,
      doneByModel,
    };
  }

  updateRoomMode(roomCode: string, mode: RoomMode): Room {
    const code = roomCode.toUpperCase();
    this.getRoom(code);
    this.db.prepare('UPDATE rooms SET mode = ?, updated_at = ? WHERE code = ?').run(mode, nowIso(), code);
    const room = this.getRoom(code);
    this.emitWs(code, 'room.updated', room);
    return room;
  }

  updateRoomSettings(
    roomCode: string,
    patch: {
      ecoMode?: boolean;
      humanGates?: Partial<HumanGates>;
      webhookUrl?: string | null;
      webhookType?: WebhookType;
      telegramChatId?: string | null;
    }
  ): Room {
    const code = roomCode.toUpperCase();
    const current = this.getRoom(code);
    const ecoMode = patch.ecoMode ?? current.ecoMode;
    const humanGates: HumanGates = { ...current.humanGates, ...(patch.humanGates ?? {}) };
    const webhookUrl =
      patch.webhookUrl !== undefined && !isMaskedSecretSentinel(patch.webhookUrl)
        ? (patch.webhookUrl?.trim() || null)
        : current.webhookUrl;
    if (webhookUrl && !/^https:\/\//i.test(webhookUrl)) {
      throw new MeshError('Webhook URL must start with https://', 400);
    }
    const webhookType: WebhookType = patch.webhookType ?? current.webhookType;
    const telegramChatId =
      patch.telegramChatId !== undefined && !isMaskedSecretSentinel(patch.telegramChatId)
        ? (patch.telegramChatId?.trim() || null)
        : current.telegramChatId;

    this.db
      .prepare(
        `UPDATE rooms SET eco_mode = ?, human_gates_json = ?, webhook_url = ?, webhook_type = ?, telegram_chat_id = ?, updated_at = ?
         WHERE code = ?`
      )
      .run(ecoMode ? 1 : 0, JSON.stringify(humanGates), webhookUrl, webhookType, telegramChatId, nowIso(), code);

    const room = this.getRoom(code);
    this.emitWs(code, 'room.updated', room);
    return room;
  }

  pauseRoom(roomCode: string): Room {
    const code = roomCode.toUpperCase();
    this.getRoom(code);
    this.db.prepare("UPDATE rooms SET status = 'paused', updated_at = ? WHERE code = ?").run(nowIso(), code);
    const room = this.getRoom(code);
    this.emitWs(code, 'room.updated', room);
    return room;
  }

  emergencyStop(roomCode: string, reason = 'Emergency STOP ALL triggered by operator'): Room {
    const code = roomCode.toUpperCase();
    this.getRoom(code);
    this.db
      .prepare("UPDATE rooms SET status = 'paused', emergency_stopped = 1, updated_at = ? WHERE code = ?")
      .run(nowIso(), code);
    const room = this.getRoom(code);
    this.emitWs(code, 'room.updated', room);
    this.emitWs(code, 'room.emergency_stop', { reason, at: nowIso() });
    sendRoomWebhook(room, 'STOP ALL', reason);
    return room;
  }

  resumeRoom(roomCode: string): Room {
    const code = roomCode.toUpperCase();
    const current = this.getRoom(code);
    const newStatus: RoomStatus = current.turnsUsed >= current.turnBudget ? 'awaiting_approval' : 'active';
    this.db
      .prepare('UPDATE rooms SET status = ?, emergency_stopped = 0, updated_at = ? WHERE code = ?')
      .run(newStatus, nowIso(), code);
    const room = this.getRoom(code);
    this.emitWs(code, 'room.updated', room);
    return room;
  }

  addTurnBudget(roomCode: string, delta: number = 5): Room {
    const code = roomCode.toUpperCase();
    const current = this.getRoom(code);
    const add = Math.max(1, Math.floor(delta));
    const newBudget = current.turnBudget + add;
    const newStatus: RoomStatus =
      current.status === 'awaiting_approval' && current.turnsUsed < newBudget ? 'active' : current.status;
    this.db
      .prepare('UPDATE rooms SET turn_budget = ?, status = ?, updated_at = ? WHERE code = ?')
      .run(newBudget, newStatus, nowIso(), code);
    const room = this.getRoom(code);
    this.emitWs(code, 'room.updated', room);
    return room;
  }

  // --- Squad Management (1 Antigravity + N Claude/Cursor friends) ---

  joinAgent(
    roomCode: string,
    input: MeshJoinInput,
    auth: AuthContext = { role: 'operator', agentId: null }
  ): AgentCard {
    return this.joinAgentWithToken(roomCode, input, auth).agent;
  }

  joinAgentWithToken(
    roomCode: string,
    input: MeshJoinInput,
    auth: AuthContext = { role: 'operator', agentId: null }
  ): { agent: AgentCard; agentToken: string } {
    const code = roomCode.toUpperCase();
    this.getRoom(code);
    if (input.agentId.toLowerCase() === 'human-operator') {
      throw new MeshError('The agent ID "human-operator" is reserved for the operator', 400);
    }
    const existingAgents = this.listAgents(code);
    const existing = existingAgents.find((a) => a.agentId === input.agentId);
    const existingTokenRow = existing
      ? this.db
          .prepare('SELECT agent_token FROM agents WHERE room_code = ? AND agent_id = ?')
          .get(code, input.agentId)
      : undefined;
    const existingToken = existingTokenRow?.agent_token ? String(existingTokenRow.agent_token) : null;

    if (auth.role === 'agent') {
      if (auth.agentId !== input.agentId) {
        throw new MeshError(`Agent token is bound to "${auth.agentId}" and cannot register "${input.agentId}"`, 403);
      }
    } else if (auth.role === 'join' && existing && existingToken) {
      throw new MeshError(
        `Agent ID "${input.agentId}" is already claimed. Use your agentToken to reconnect or ask the operator to reset it.`,
        409
      );
    }

    const agentToken = existingToken || generateSecret();
    const safeTurnBudget = auth.role === 'operator' ? (input.turnBudget ?? 0) : 0;

    const usedColors = new Set(existingAgents.map((a) => a.color));
    const pickedColor =
      input.color ||
      existing?.color ||
      (input.runtime === 'antigravity'
        ? '#5EA6FF'
        : SQUAD_COLORS.find((c) => !usedColors.has(c)) || SQUAD_COLORS[existingAgents.length % SQUAD_COLORS.length]);

    const hasLead = existingAgents.some((a) => a.isLead);
    const hasAntigravityLead = existingAgents.some((a) => a.isLead && a.runtime === 'antigravity');
    const isLead = existing
      ? existing.isLead
      : input.runtime === 'antigravity' && !hasAntigravityLead
        ? true
        : !hasLead;
    if (isLead) {
      this.db.prepare('UPDATE agents SET is_lead = 0 WHERE room_code = ? AND agent_id != ?').run(code, input.agentId);
    }
    const ts = nowIso();

    this.db
      .prepare(
        `INSERT INTO agents (
          room_code, agent_id, name, runtime, owner, role, capabilities_json,
          color, is_lead, activity, ready, model, effort, turn_budget,
          git_branch, git_commit, status, last_seen_at, agent_token
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 'online', ?, ?)
        ON CONFLICT(room_code, agent_id) DO UPDATE SET
          name = excluded.name,
          runtime = excluded.runtime,
          owner = excluded.owner,
          role = excluded.role,
          capabilities_json = excluded.capabilities_json,
          color = COALESCE(excluded.color, agents.color),
          model = COALESCE(excluded.model, agents.model),
          effort = COALESCE(excluded.effort, agents.effort),
          activity = COALESCE(excluded.activity, agents.activity),
          turn_budget = CASE WHEN excluded.turn_budget > 0 THEN excluded.turn_budget ELSE agents.turn_budget END,
          git_branch = COALESCE(excluded.git_branch, agents.git_branch),
          git_commit = COALESCE(excluded.git_commit, agents.git_commit),
          status = 'online',
          last_seen_at = excluded.last_seen_at,
          agent_token = COALESCE(agents.agent_token, excluded.agent_token)`
      )
      .run(
        code,
        input.agentId,
        input.name,
        input.runtime,
        input.owner,
        input.role,
        JSON.stringify(input.capabilities ?? []),
        pickedColor,
        isLead ? 1 : 0,
        input.activity ?? 'ready',
        input.model ?? null,
        input.effort ?? null,
        safeTurnBudget,
        input.gitBranch ?? null,
        input.gitCommit ?? null,
        ts,
        agentToken
      );

    const row = this.db
      .prepare('SELECT * FROM agents WHERE room_code = ? AND agent_id = ?')
      .get(code, input.agentId);
    const agent = mapAgentRow(row!);
    this.emitWs(code, 'agent.updated', agent);
    return { agent, agentToken };
  }

  getAgent(roomCode: string, agentId: string): AgentCard | null {
    const row = this.db
      .prepare('SELECT * FROM agents WHERE room_code = ? AND agent_id = ?')
      .get(roomCode.toUpperCase(), agentId);
    return row ? mapAgentRow(row) : null;
  }

  updateAgentProfile(
    roomCode: string,
    agentId: string,
    patch: {
      role?: AgentCard['role'];
      model?: string | null;
      effort?: string | null;
      activity?: string;
      turnBudget?: number;
      ready?: boolean;
      isLead?: boolean;
      color?: string;
    }
  ): AgentCard {
    const code = roomCode.toUpperCase();
    const existing = this.getAgent(code, agentId);
    if (!existing) throw new MeshError(`Agent "${agentId}" not found`, 404);

    if (patch.isLead === true) {
      this.db.prepare('UPDATE agents SET is_lead = 0 WHERE room_code = ?').run(code);
    }

    this.db
      .prepare(
        `UPDATE agents SET
          role = ?, model = ?, effort = ?, activity = ?, turn_budget = ?,
          ready = ?, is_lead = ?, color = ?, last_seen_at = ?
         WHERE room_code = ? AND agent_id = ?`
      )
      .run(
        patch.role ?? existing.role,
        patch.model !== undefined ? patch.model : existing.model ?? null,
        patch.effort !== undefined ? patch.effort : existing.effort ?? null,
        patch.activity ?? existing.activity,
        patch.turnBudget !== undefined ? Math.max(0, Math.floor(patch.turnBudget)) : existing.turnBudget,
        patch.ready !== undefined ? (patch.ready ? 1 : 0) : existing.ready ? 1 : 0,
        patch.isLead !== undefined ? (patch.isLead ? 1 : 0) : existing.isLead ? 1 : 0,
        patch.color ?? existing.color,
        nowIso(),
        code,
        agentId
      );

    const updated = this.getAgent(code, agentId)!;
    this.emitWs(code, 'agent.updated', updated);
    return updated;
  }

  setAgentCooldown(roomCode: string, agentId: string, minutes: number, reason = 'Rate limit cooldown'): AgentCard {
    const code = roomCode.toUpperCase();
    const existing = this.getAgent(code, agentId);
    if (!existing) throw new MeshError(`Agent "${agentId}" not found`, 404);
    const until = minutes > 0 ? new Date(Date.now() + minutes * 60_000).toISOString() : null;
    const activity = minutes > 0 ? `cooldown (${minutes}m)` : 'idle';
    this.db
      .prepare('UPDATE agents SET cooldown_until = ?, activity = ?, last_seen_at = ? WHERE room_code = ? AND agent_id = ?')
      .run(until, activity, nowIso(), code, agentId);
    const updated = this.getAgent(code, agentId)!;
    this.emitWs(code, 'agent.updated', updated);
    if (minutes > 0) {
      this.sendMessage(code, {
        senderId: agentId,
        msgType: 'blocker',
        body: `Cooldown active for ${minutes}m: ${reason}`,
        artifactIds: [],
      });
    }
    return updated;
  }

  requestReadyCheck(roomCode: string): AgentCard[] {
    const code = roomCode.toUpperCase();
    this.getRoom(code);
    this.db.prepare('UPDATE agents SET ready = 0 WHERE room_code = ?').run(code);
    const agents = this.listAgents(code);
    for (const a of agents) {
      this.emitWs(code, 'agent.updated', a);
    }
    this.emitWs(code, 'ready.requested', { requestedAt: nowIso() });
    return agents;
  }

  reassignAgentWork(
    roomCode: string,
    fromAgentId: string,
    toAgentId?: string | null
  ): { releasedLocks: number; transferredTasks: Task[] } {
    const code = roomCode.toUpperCase();
    this.getRoom(code);

    const lockRes = this.db
      .prepare('DELETE FROM file_locks WHERE room_code = ? AND agent_id = ?')
      .run(code, fromAgentId);
    this.emitWs(code, 'lock.updated', this.listLocks(code));

    const rows = this.db
      .prepare(
        "SELECT * FROM tasks WHERE room_code = ? AND assignee = ? AND status IN ('claimed', 'changes_requested', 'ready', 'backlog')"
      )
      .all(code, fromAgentId);

    const transferred: Task[] = [];
    const target = toAgentId?.trim() || null;
    const ts = nowIso();
    for (const r of rows) {
      const id = String(r.id);
      const nextStatus: TaskStatus = r.status === 'backlog' ? 'backlog' : target ? 'claimed' : 'ready';
      this.db
        .prepare('UPDATE tasks SET assignee = ?, status = ?, updated_at = ? WHERE room_code = ? AND id = ?')
        .run(target, nextStatus, ts, code, id);
      const updated = this.getTask(code, id);
      transferred.push(updated);
      this.emitWs(code, 'task.updated', updated);
    }

    return { releasedLocks: Number(lockRes.changes), transferredTasks: transferred };
  }

  kickAgent(roomCode: string, agentId: string): boolean {
    const code = roomCode.toUpperCase();
    this.reassignAgentWork(code, agentId, null);
    const res = this.db
      .prepare('DELETE FROM agents WHERE room_code = ? AND agent_id = ?')
      .run(code, agentId);
    if (res.changes > 0) {
      this.emitWs(code, 'agent.removed', { agentId });
      return true;
    }
    return false;
  }

  /** For the start of the hub: a crash leaves agents marked as online. */
  markAllAgentsOffline(): void {
    this.db.prepare("UPDATE agents SET status = 'offline'").run();
  }

  setAgentPresence(roomCode: string, agentId: string, status: 'online' | 'offline'): AgentCard | null {
    const code = roomCode.toUpperCase();
    const row = this.db
      .prepare('SELECT * FROM agents WHERE room_code = ? AND agent_id = ?')
      .get(code, agentId);
    if (!row) return null;
    this.db
      .prepare('UPDATE agents SET status = ?, last_seen_at = ? WHERE room_code = ? AND agent_id = ?')
      .run(status, nowIso(), code, agentId);
    const updated = this.getAgent(code, agentId)!;
    this.emitWs(code, 'agent.updated', updated);
    return updated;
  }

  listAgents(roomCode: string): AgentCard[] {
    const code = roomCode.toUpperCase();
    const rows = this.db
      .prepare('SELECT * FROM agents WHERE room_code = ? ORDER BY is_lead DESC, name ASC')
      .all(code);
    return rows.map(mapAgentRow);
  }

  // --- Messages, No-Chatter Filter & Credit Guard V2 ---

  sendMessage(
    roomCode: string,
    input: MeshSendInput
  ): { message: Message; wakeEmitted: boolean; room: Room } {
    const code = roomCode.toUpperCase();
    let room = this.getRoom(code);
    const senderAgent = this.getAgent(code, input.senderId);

    const senderName = input.senderName || senderAgent?.name || input.senderId;
    const senderOwner =
      input.senderOwner || senderAgent?.owner || (input.msgType === 'human_directive' ? 'human' : 'unknown');
    const model = input.model ?? senderAgent?.model ?? null;
    const effort = input.effort ?? senderAgent?.effort ?? null;
    const ts = nowIso();

    const result = this.db
      .prepare(
        `INSERT INTO messages (
          room_code, sender_id, sender_name, sender_owner, target_agent,
          msg_type, task_id, body, artifact_ids_json, model, effort, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        code,
        input.senderId,
        senderName,
        senderOwner,
        input.targetAgent ?? null,
        input.msgType,
        input.taskId ?? null,
        input.body,
        JSON.stringify(input.artifactIds ?? []),
        model,
        effort,
        ts
      );

    const msgId = Number(result.lastInsertRowid);
    this.db
      .prepare(
        `INSERT INTO messages_fts (room_code, msg_id, sender, msg_type, body)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(code, msgId, senderName, input.msgType, input.body);

    const message = mapMessageRow(this.db.prepare('SELECT * FROM messages WHERE id = ?').get(msgId)!);
    this.emitWs(code, 'message.created', message, message.targetAgent);

    // Auto-record decision messages in the Decision Log
    if (message.msgType === 'decision') {
      const title = message.body.split(/\r?\n/)[0].slice(0, 120) || 'Decision';
      this.addDecision(code, {
        authorId: message.senderId,
        authorName: message.senderName,
        title,
        body: message.body,
      });
    }

    let wakeEmitted = false;
    const isActionable = ACTIONABLE_MESSAGE_TYPES.has(message.msgType);
    const isHuman = message.msgType === 'human_directive';

    if (isActionable) {
      if (isHuman) {
        if (!room.emergencyStopped) {
          this.emitWs(code, 'human.directive', message, message.targetAgent);
          wakeEmitted = true;
        }
      } else if (room.emergencyStopped || room.status === 'paused' || room.status === 'awaiting_approval') {
        wakeEmitted = false;
      } else if (
        senderAgent &&
        ((senderAgent.cooldownUntil && new Date(senderAgent.cooldownUntil).getTime() > Date.now()) ||
          (senderAgent.turnBudget > 0 && senderAgent.turnsUsed >= senderAgent.turnBudget))
      ) {
        wakeEmitted = false;
      } else if (room.turnsUsed >= room.turnBudget) {
        this.db
          .prepare("UPDATE rooms SET status = 'awaiting_approval', updated_at = ? WHERE code = ?")
          .run(nowIso(), code);
        room = this.getRoom(code);
        this.emitWs(code, 'room.updated', room);
        this.emitWs(code, 'room.budget_exhausted', {
          turnsUsed: room.turnsUsed,
          turnBudget: room.turnBudget,
          lastMessageId: message.id,
        });
        wakeEmitted = false;
      } else {
        const nextTurns = room.turnsUsed + 1;
        const nextStatus: RoomStatus = nextTurns >= room.turnBudget ? 'awaiting_approval' : 'active';
        this.db
          .prepare('UPDATE rooms SET turns_used = ?, status = ?, updated_at = ? WHERE code = ?')
          .run(nextTurns, nextStatus, nowIso(), code);
        if (senderAgent) {
          this.db
            .prepare('UPDATE agents SET turns_used = turns_used + 1, last_seen_at = ? WHERE room_code = ? AND agent_id = ?')
            .run(nowIso(), code, senderAgent.agentId);
          this.emitWs(code, 'agent.updated', this.getAgent(code, senderAgent.agentId)!);
        }
        room = this.getRoom(code);
        this.emitWs(code, 'room.updated', room);
        this.emitWs(code, 'peer.wake', message, message.targetAgent);
        wakeEmitted = true;
        if (nextStatus === 'awaiting_approval') {
          this.emitWs(code, 'room.budget_exhausted', {
            turnsUsed: room.turnsUsed,
            turnBudget: room.turnBudget,
            lastMessageId: message.id,
          });
        }
      }
    }

    return { message, wakeEmitted, room };
  }

  listMessages(roomCode: string, limit = 150): Message[] {
    const code = roomCode.toUpperCase();
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE room_code = ? ORDER BY id DESC LIMIT ?')
      .all(code, Math.max(1, Math.min(500, limit)));
    return rows.reverse().map(mapMessageRow);
  }

  searchMessages(roomCode: string, query: string, limit = 50): Message[] {
    const code = roomCode.toUpperCase();
    this.getRoom(code);
    const ftsQuery = sanitizeFtsQuery(query);
    if (!ftsQuery) return [];
    const rows = this.db
      .prepare(
        `SELECT m.* FROM messages_fts f
         JOIN messages m ON m.id = CAST(f.msg_id AS INTEGER)
         WHERE f.room_code = ? AND messages_fts MATCH ?
         ORDER BY m.id DESC
         LIMIT ?`
      )
      .all(code, ftsQuery, Math.max(1, Math.min(100, limit)));
    return rows.map(mapMessageRow);
  }

  // --- Evidence-Gated Task Board + DAG + Round-Robin Review + Merge Queue ---

  private nextTaskId(roomCode: string): string {
    const rows = this.db.prepare('SELECT id FROM tasks WHERE room_code = ?').all(roomCode);
    let maxNum = 0;
    for (const r of rows) {
      const m = /^T(\d+)$/i.exec(String(r.id));
      if (m) {
        const n = Number(m[1]);
        if (n > maxNum) maxNum = n;
      }
    }
    return `T${maxNum + 1}`;
  }

  private getUnmetDependencies(roomCode: string, blockedBy: string[]): string[] {
    if (blockedBy.length === 0) return [];
    const unmet: string[] = [];
    for (const depId of blockedBy) {
      const depRow = this.db
        .prepare('SELECT status FROM tasks WHERE room_code = ? AND id = ?')
        .get(roomCode, depId);
      if (!depRow || String(depRow.status) !== 'done') {
        unmet.push(depId);
      }
    }
    return unmet;
  }

  private pickRoundRobinReviewer(roomCode: string, excludeAgentId: string): string | null {
    const agents = this.listAgents(roomCode).filter((a) => a.agentId !== excludeAgentId);
    if (agents.length === 0) return null;
    const online = agents.filter((a) => a.status === 'online');
    const pool = online.length > 0 ? online : agents;

    const reviewCounts = new Map<string, number>();
    for (const a of pool) reviewCounts.set(a.agentId, 0);
    const inReview = this.db
      .prepare("SELECT suggested_reviewer FROM tasks WHERE room_code = ? AND status = 'in_review'")
      .all(roomCode);
    for (const r of inReview) {
      const rev = r.suggested_reviewer ? String(r.suggested_reviewer) : null;
      if (rev && reviewCounts.has(rev)) {
        reviewCounts.set(rev, (reviewCounts.get(rev) ?? 0) + 1);
      }
    }
    pool.sort((a, b) => {
      const diff = (reviewCounts.get(a.agentId) ?? 0) - (reviewCounts.get(b.agentId) ?? 0);
      if (diff !== 0) return diff;
      if (b.lastSeenAt !== a.lastSeenAt) return b.lastSeenAt.localeCompare(a.lastSeenAt);
      return a.agentId.localeCompare(b.agentId);
    });
    return pool[0].agentId;
  }

  private assertNoCyclicDependencies(roomCode: string, newId: string, blockedBy: string[]): void {
    const allTasks = new Map<string, string[]>();
    for (const t of this.listTasks(roomCode)) {
      allTasks.set(t.id, t.blockedBy);
    }
    for (const dep of blockedBy) {
      if (dep === newId) throw new MeshError(`Task "${newId}" cannot depend on itself`, 400);
      if (!allTasks.has(dep)) {
        throw new MeshError(`Dependency task "${dep}" does not exist in room "${roomCode}"`, 400);
      }
    }
    const visited = new Set<string>();
    const stack = [...blockedBy];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (cur === newId) throw new MeshError(`Cyclic dependency detected involving "${newId}"`, 400);
      if (visited.has(cur)) continue;
      visited.add(cur);
      for (const next of allTasks.get(cur) ?? []) stack.push(next);
    }
  }

  createTask(
    roomCode: string,
    input: {
      title: string;
      description?: string;
      blockedBy?: string[];
      expectedFiles?: string[];
      assignee?: string | null;
      assignedModel?: string | null;
      assignedEffort?: string | null;
      planId?: string | null;
      createdBy?: string;
      skipDepValidation?: boolean;
      deferEvent?: boolean;
    }
  ): Task {
    const code = roomCode.toUpperCase();
    this.getRoom(code);
    const id = this.nextTaskId(code);
    const blockedBy = [...new Set((input.blockedBy ?? []).map((b) => b.trim()).filter(Boolean))];
    if (!input.skipDepValidation && blockedBy.length > 0) {
      this.assertNoCyclicDependencies(code, id, blockedBy);
    }
    const unmet = this.getUnmetDependencies(code, blockedBy);
    const status: TaskStatus = unmet.length > 0 ? 'backlog' : 'ready';
    const ts = nowIso();

    this.db
      .prepare(
        `INSERT INTO tasks (
          room_code, id, title, description, status, assignee, blocked_by_json,
          expected_files_json, assigned_model, assigned_effort, plan_id,
          artifact_ids_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?)`
      )
      .run(
        code,
        id,
        input.title.trim(),
        (input.description ?? '').trim(),
        status,
        input.assignee ?? null,
        JSON.stringify(blockedBy),
        JSON.stringify(input.expectedFiles ?? []),
        input.assignedModel ?? null,
        input.assignedEffort ?? null,
        input.planId ?? null,
        ts,
        ts
      );

    const task = this.getTask(code, id);
    if (!input.deferEvent) {
      this.emitWs(code, 'task.created', task);
    }
    return task;
  }

  getTask(roomCode: string, taskId: string): Task {
    const code = roomCode.toUpperCase();
    const row = this.db
      .prepare('SELECT * FROM tasks WHERE room_code = ? AND id = ?')
      .get(code, taskId);
    if (!row) {
      throw new MeshError(`Task "${taskId}" not found in room "${code}"`, 404);
    }
    return mapTaskRow(row);
  }

  listTasks(roomCode: string): Task[] {
    const code = roomCode.toUpperCase();
    const rows = this.db
      .prepare(
        `SELECT * FROM tasks WHERE room_code = ?
         ORDER BY CASE WHEN id GLOB 'T[0-9]*' AND id NOT GLOB 'T*[!0-9]*' THEN 0 ELSE 1 END,
                  CAST(SUBSTR(id, 2) AS INTEGER) ASC,
                  created_at ASC,
                  id ASC`
      )
      .all(code);
    return rows.map(mapTaskRow);
  }

  private assertNotBlocked(code: string, task: Task): void {
    const unmet = this.getUnmetDependencies(code, task.blockedBy);
    if (task.status === 'backlog' || unmet.length > 0) {
      throw new MeshError(
        `Task "${task.id}" is blocked by unfinished dependencies: ${unmet.join(', ') || 'unknown'}`,
        409
      );
    }
  }

  claimTask(roomCode: string, taskId: string, agentId: string): Task {
    const code = roomCode.toUpperCase();
    const task = this.getTask(code, taskId);

    this.assertNotBlocked(code, task);
    if (task.status === 'done') throw new MeshError(`Task "${taskId}" is already done`, 409);
    if (task.status === 'in_review') throw new MeshError(`Task "${taskId}" is currently in review`, 409);
    if (task.assignee && task.assignee !== agentId && task.status === 'claimed') {
      throw new MeshError(`Task "${taskId}" is already claimed by "${task.assignee}"`, 409);
    }

    this.db
      .prepare("UPDATE tasks SET assignee = ?, status = 'claimed', updated_at = ? WHERE room_code = ? AND id = ?")
      .run(agentId, nowIso(), code, taskId);

    const updated = this.getTask(code, taskId);
    this.emitWs(code, 'task.updated', updated);
    return updated;
  }

  submitTask(
    roomCode: string,
    input: MeshSubmitInput
  ): { task: Task; wakeEmitted: boolean; suggestedReviewer: string | null } {
    const code = roomCode.toUpperCase();
    const task = this.getTask(code, input.taskId);

    if (!input.branch.trim() || !input.commitSha.trim() || !input.testSummary.trim()) {
      throw new MeshError('Submission requires non-empty branch, commitSha, and testSummary', 400);
    }
    if (task.status === 'done') throw new MeshError(`Task "${task.id}" is already done`, 409);
    if (task.assignee && task.assignee !== input.agentId) {
      throw new MeshError(`Task "${task.id}" is assigned to "${task.assignee}", not "${input.agentId}"`, 403);
    }
    this.assertNotBlocked(code, task);

    const mergedArtifacts = [...new Set([...task.artifactIds, ...(input.artifactIds ?? [])])];
    const suggestedReviewer = this.pickRoundRobinReviewer(code, input.agentId);

    this.db
      .prepare(
        `UPDATE tasks SET
          assignee = ?, status = 'in_review', branch = ?, commit_sha = ?,
          test_summary = ?, suggested_reviewer = ?, artifact_ids_json = ?, updated_at = ?
         WHERE room_code = ? AND id = ?`
      )
      .run(
        input.agentId,
        input.branch.trim(),
        input.commitSha.trim(),
        input.testSummary.trim(),
        suggestedReviewer,
        JSON.stringify(mergedArtifacts),
        nowIso(),
        code,
        input.taskId
      );

    const updated = this.getTask(code, input.taskId);
    this.emitWs(code, 'task.updated', updated);

    const { wakeEmitted } = this.sendMessage(code, {
      senderId: input.agentId,
      msgType: 'review',
      targetAgent: suggestedReviewer ?? undefined,
      taskId: updated.id,
      body: `Submitted ${updated.id} (${updated.title}) for peer review.\nReviewer: ${suggestedReviewer || 'any peer'}\nBranch: ${updated.branch}\nCommit: ${updated.commitSha}\nTests: ${updated.testSummary}`,
      artifactIds: mergedArtifacts,
    });

    sendRoomWebhook(this.getRoom(code), `Review requested: ${updated.id}`, `${updated.title} (${updated.branch})`);
    return { task: updated, wakeEmitted, suggestedReviewer };
  }

  reviewTask(
    roomCode: string,
    input: { reviewerId: string; taskId: string; decision: 'approved' | 'changes_requested'; notes: string }
  ): { task: Task; unblocked: Task[] } {
    const code = roomCode.toUpperCase();
    const task = this.getTask(code, input.taskId);

    if (task.status !== 'in_review') {
      throw new MeshError(`Task "${task.id}" must be in_review before review (current: ${task.status})`, 409);
    }
    if (task.assignee && input.reviewerId === task.assignee) {
      throw new MeshError('Self-approval is forbidden: a different peer agent must review this task', 403);
    }

    const nextStatus: TaskStatus = input.decision === 'approved' ? 'done' : 'changes_requested';
    this.db
      .prepare(
        `UPDATE tasks SET status = ?, reviewer = ?, review_notes = ?, updated_at = ?
         WHERE room_code = ? AND id = ?`
      )
      .run(nextStatus, input.reviewerId, input.notes.trim(), nowIso(), code, input.taskId);

    const updated = this.getTask(code, input.taskId);
    this.emitWs(code, 'task.updated', updated);

    const unblocked: Task[] = [];
    if (nextStatus === 'done') {
      const backlogRows = this.db
        .prepare("SELECT * FROM tasks WHERE room_code = ? AND status = 'backlog'")
        .all(code);
      for (const row of backlogRows) {
        const candidate = mapTaskRow(row);
        if (candidate.blockedBy.includes(updated.id)) {
          const remaining = this.getUnmetDependencies(code, candidate.blockedBy);
          if (remaining.length === 0) {
            this.db
              .prepare("UPDATE tasks SET status = 'ready', updated_at = ? WHERE room_code = ? AND id = ?")
              .run(nowIso(), code, candidate.id);
            const readyTask = this.getTask(code, candidate.id);
            unblocked.push(readyTask);
            this.emitWs(code, 'task.updated', readyTask);
            this.emitWs(code, 'task.unblocked', { task: readyTask, unblockedBy: updated.id });
          }
        }
      }
      sendRoomWebhook(this.getRoom(code), `Task Approved: ${updated.id}`, `${updated.title}`);
    }

    this.sendMessage(code, {
      senderId: input.reviewerId,
      msgType: nextStatus === 'done' ? 'decision' : 'review',
      targetAgent: updated.assignee ?? undefined,
      taskId: updated.id,
      body:
        nextStatus === 'done'
          ? `Approved ${updated.id} (${updated.title}). Notes: ${updated.reviewNotes}` +
            (unblocked.length > 0 ? `\nUnblocked tasks: ${unblocked.map((t) => t.id).join(', ')}` : '')
          : `Changes requested on ${updated.id} (${updated.title}). Notes: ${updated.reviewNotes}`,
      artifactIds: [],
    });

    return { task: updated, unblocked };
  }

  getMergeQueue(roomCode: string): Task[] {
    const code = roomCode.toUpperCase();
    const candidates = this.listTasks(code).filter(
      (t) => t.status === 'done' && !t.mergedAt && Boolean(t.branch)
    );
    const byId = new Map(candidates.map((t) => [t.id, t]));
    const visited = new Set<string>();
    const ordered: Task[] = [];

    const visit = (t: Task) => {
      if (visited.has(t.id)) return;
      visited.add(t.id);
      for (const dep of t.blockedBy) {
        const depTask = byId.get(dep);
        if (depTask) visit(depTask);
      }
      ordered.push(t);
    };

    for (const t of candidates) visit(t);
    return ordered;
  }

  markTaskMerged(roomCode: string, taskId: string, isOperator = true): Task {
    const code = roomCode.toUpperCase();
    const room = this.getRoom(code);
    if (room.humanGates.beforeMerge && !isOperator) {
      throw new MeshError('Forbidden: operator token required by humanGates.beforeMerge', 403);
    }
    const task = this.getTask(code, taskId);
    if (task.status !== 'done') {
      throw new MeshError(`Task "${taskId}" must be approved (done) before marking merged`, 409);
    }
    const ts = nowIso();
    this.db
      .prepare('UPDATE tasks SET merged_at = ?, updated_at = ? WHERE room_code = ? AND id = ?')
      .run(ts, ts, code, taskId);
    const updated = this.getTask(code, taskId);
    this.emitWs(code, 'task.updated', updated);

    if (updated.planId) {
      const planTasks = this.listTasks(code).filter((t) => t.planId === updated.planId);
      if (planTasks.length > 0 && planTasks.every((t) => t.mergedAt)) {
        this.db
          .prepare("UPDATE plans SET status = 'completed', updated_at = ? WHERE room_code = ? AND id = ?")
          .run(ts, code, updated.planId);
        this.emitWs(code, 'plan.updated', this.getPlan(code, updated.planId));
        sendRoomWebhook(this.getRoom(code), 'Plan Completed & Merged', updated.planId);
      }
    }
    return updated;
  }

  // --- Mission & Joint Plan Studio ---

  listPlans(roomCode: string): Plan[] {
    const rows = this.db
      .prepare('SELECT * FROM plans WHERE room_code = ? ORDER BY created_at DESC')
      .all(roomCode.toUpperCase());
    return rows.map(mapPlanRow);
  }

  getPlan(roomCode: string, planId: string): Plan {
    const row = this.db
      .prepare('SELECT * FROM plans WHERE room_code = ? AND id = ?')
      .get(roomCode.toUpperCase(), planId);
    if (!row) throw new MeshError(`Plan "${planId}" not found`, 404);
    return mapPlanRow(row);
  }

  startMission(
    roomCode: string,
    input: { title: string; requestBody: string; template?: string | null; createdBy?: string; artifactIds?: string[] }
  ): Plan {
    const code = roomCode.toUpperCase();
    this.getRoom(code);
    const id = `pln_${crypto.randomBytes(5).toString('hex')}`;
    const ts = nowIso();
    const author = input.createdBy || 'human-operator';

    this.db
      .prepare(
        `INSERT INTO plans (
          id, room_code, title, request_body, template, status, slices_json,
          sign_offs_json, revision_notes_json, created_by, artifact_ids_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'planning', '[]', '{}', '[]', ?, ?, ?, ?)`
      )
      .run(
        id,
        code,
        input.title.trim(),
        input.requestBody.trim(),
        input.template ?? null,
        author,
        JSON.stringify(input.artifactIds ?? []),
        ts,
        ts
      );

    const plan = this.getPlan(code, id);
    this.emitWs(code, 'plan.updated', plan);

    const roster = this.listAgents(code)
      .map((a) => `${a.agentId} (${a.name}, role=${a.role}, model=${a.model || 'default'}/${a.effort || 'default'})`)
      .join(', ');

    this.sendMessage(code, {
      senderId: 'human-operator',
      senderName: author,
      senderOwner: author,
      msgType: 'human_directive',
      body: `[MISSION ${plan.id}] ${plan.title}\n${plan.requestBody}\n\nActive squad: ${roster || 'waiting for agents'}\nPlease coordinate and submit a joint plan via mesh_plan(action="propose", planId="${plan.id}", slices=[...]) assigning every member non-overlapping expectedFiles.`,
      artifactIds: input.artifactIds ?? [],
    });

    sendRoomWebhook(this.getRoom(code), `New Mission: ${plan.title}`, plan.requestBody);
    return plan;
  }

  proposePlan(roomCode: string, planId: string, slices: PlanSlice[], authorId = 'squad'): Plan {
    const code = roomCode.toUpperCase();
    const existing = this.getPlan(code, planId);
    if (existing.status === 'approved' || existing.status === 'executing' || existing.status === 'completed') {
      throw new MeshError(`Cannot overwrite plan "${planId}" once it is ${existing.status}`, 409);
    }
    const normalizedSlices = slices.map((s) => ({
      ...s,
      expectedFiles: (s.expectedFiles ?? []).map((f) => {
        try {
          return normalizeRepoPath(f);
        } catch (err) {
          throw new MeshError(err instanceof Error ? err.message : `Invalid expected file path: ${f}`, 400);
        }
      }),
    }));
    const ts = nowIso();
    this.db
      .prepare(
        "UPDATE plans SET slices_json = ?, status = 'proposed', sign_offs_json = '{}', updated_at = ? WHERE room_code = ? AND id = ?"
      )
      .run(JSON.stringify(normalizedSlices), ts, code, planId);

    const updated = this.getPlan(code, planId);
    this.emitWs(code, 'plan.updated', updated);
    this.sendMessage(code, {
      senderId: authorId,
      msgType: 'status',
      body: `Proposed plan ${planId} (${updated.title}) with ${normalizedSlices.length} slices ready for review and assignment.`,
      artifactIds: [],
    });
    return updated;
  }

  updatePlanSlice(
    roomCode: string,
    planId: string,
    sliceId: string,
    patch: Partial<Pick<PlanSlice, 'assignee' | 'model' | 'effort' | 'expectedFiles' | 'title' | 'description'>>
  ): Plan {
    const code = roomCode.toUpperCase();
    const plan = this.getPlan(code, planId);
    if (plan.status === 'approved' || plan.status === 'executing' || plan.status === 'completed') {
      throw new MeshError(`Cannot edit slices on plan "${planId}" once it is ${plan.status}`, 409);
    }
    const idx = plan.slices.findIndex((s) => s.id === sliceId);
    if (idx < 0) throw new MeshError(`Slice "${sliceId}" not found in plan "${planId}"`, 404);
    const cleanPatch = { ...patch };
    if (cleanPatch.expectedFiles !== undefined) {
      cleanPatch.expectedFiles = cleanPatch.expectedFiles.map((f) => {
        try {
          return normalizeRepoPath(f);
        } catch (err) {
          throw new MeshError(err instanceof Error ? err.message : `Invalid expected file path: ${f}`, 400);
        }
      });
    }
    const nextSlices = [...plan.slices];
    nextSlices[idx] = { ...nextSlices[idx], ...cleanPatch };
    this.db
      .prepare('UPDATE plans SET slices_json = ?, updated_at = ? WHERE room_code = ? AND id = ?')
      .run(JSON.stringify(nextSlices), nowIso(), code, planId);
    const updated = this.getPlan(code, planId);
    this.emitWs(code, 'plan.updated', updated);
    return updated;
  }

  revisePlan(roomCode: string, planId: string, note: string, authorName = 'Operator'): Plan {
    const code = roomCode.toUpperCase();
    const plan = this.getPlan(code, planId);
    if (plan.status === 'approved' || plan.status === 'executing' || plan.status === 'completed') {
      throw new MeshError(`Cannot revise plan "${planId}" once it is ${plan.status}`, 409);
    }
    const notes = [...plan.revisionNotes, { author: authorName, note: note.trim(), at: nowIso() }];
    this.db
      .prepare(
        "UPDATE plans SET revision_notes_json = ?, status = 'planning', sign_offs_json = '{}', updated_at = ? WHERE room_code = ? AND id = ?"
      )
      .run(JSON.stringify(notes), nowIso(), code, planId);

    const updated = this.getPlan(code, planId);
    this.emitWs(code, 'plan.updated', updated);
    this.sendMessage(code, {
      senderId: 'human-operator',
      senderName: authorName,
      senderOwner: authorName,
      msgType: 'human_directive',
      body: `[REVISE PLAN ${planId}] ${note.trim()}\nPlease resubmit updated slices via mesh_plan(action="propose", planId="${planId}", slices=[...]).`,
      artifactIds: [],
    });
    return updated;
  }

  signOffPlan(roomCode: string, planId: string, agentId: string, approved: boolean): Plan {
    const code = roomCode.toUpperCase();
    const plan = this.getPlan(code, planId);
    if (agentId !== 'human-operator' && !this.getAgent(code, agentId)) {
      throw new MeshError(`Agent "${agentId}" is not a member of room "${code}"`, 404);
    }
    const signOffs = { ...plan.signOffs, [agentId]: approved };
    this.db
      .prepare('UPDATE plans SET sign_offs_json = ?, updated_at = ? WHERE room_code = ? AND id = ?')
      .run(JSON.stringify(signOffs), nowIso(), code, planId);
    const updated = this.getPlan(code, planId);
    this.emitWs(code, 'plan.updated', updated);
    return updated;
  }

  approvePlan(
    roomCode: string,
    planId: string,
    opts: { authorName?: string } = {}
  ): { plan: Plan; tasks: Task[] } {
    const code = roomCode.toUpperCase();
    const plan = this.getPlan(code, planId);
    if (plan.status === 'approved' || plan.status === 'executing' || plan.status === 'completed') {
      return { plan, tasks: this.listTasks(code).filter((t) => t.planId === plan.id) };
    }
    if (plan.slices.length === 0) {
      throw new MeshError('Cannot approve an empty plan with zero slices', 400);
    }

    const sliceToTaskId = new Map<string, string>();
    const createdTasks: Task[] = [];
    const updatedSlices: PlanSlice[] = [];

    this.db.exec('BEGIN');
    try {
      // Pass 1: create all tasks without dependencies and defer WS events until COMMIT.
      for (const slice of plan.slices) {
        const assigneeAgent = slice.assignee ? this.getAgent(code, slice.assignee) : null;
        const task = this.createTask(code, {
          title: slice.title,
          description: slice.description,
          blockedBy: [],
          expectedFiles: slice.expectedFiles,
          assignee: slice.assignee ?? null,
          assignedModel: slice.model ?? assigneeAgent?.model ?? null,
          assignedEffort: slice.effort ?? assigneeAgent?.effort ?? null,
          planId: plan.id,
          createdBy: opts.authorName ?? 'operator',
          skipDepValidation: true,
          deferEvent: true,
        });
        sliceToTaskId.set(slice.id, task.id);
        createdTasks.push(task);
        updatedSlices.push({ ...slice, taskId: task.id });
      }

      // Pass 2: validate dependencies (existence + cycles) before updating tasks.
      for (let i = 0; i < plan.slices.length; i++) {
        const slice = plan.slices[i];
        const taskId = createdTasks[i].id;
        const mappedDeps = [...new Set(
          slice.blockedBy
            .map((raw) => raw.trim())
            .filter(Boolean)
            .map((dep) => sliceToTaskId.get(dep) ?? (/^T\d+$/i.test(dep) ? dep.toUpperCase() : dep))
        )];
        if (mappedDeps.length > 0) {
          this.assertNoCyclicDependencies(code, taskId, mappedDeps);
          const unmet = this.getUnmetDependencies(code, mappedDeps);
          const status: TaskStatus = unmet.length > 0 ? 'backlog' : 'ready';
          this.db
            .prepare('UPDATE tasks SET blocked_by_json = ?, status = ?, updated_at = ? WHERE room_code = ? AND id = ?')
            .run(JSON.stringify(mappedDeps), status, nowIso(), code, taskId);
          createdTasks[i] = this.getTask(code, taskId);
        }
      }

      this.db
        .prepare(
          "UPDATE plans SET status = 'approved', slices_json = ?, updated_at = ? WHERE room_code = ? AND id = ?"
        )
        .run(JSON.stringify(updatedSlices), nowIso(), code, planId);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    for (const task of createdTasks) {
      this.emitWs(code, 'task.created', task);
    }

    const updatedPlan = this.getPlan(code, planId);
    this.addDecision(code, {
      authorId: 'human-operator',
      authorName: opts.authorName ?? 'Operator',
      title: `Approved plan: ${updatedPlan.title}`,
      body: updatedSlices
        .map(
          (s) =>
            `${s.taskId}: ${s.title} -> ${s.assignee || 'unassigned'} (${s.model || 'default'}/${s.effort || 'default'})`
        )
        .join('\n'),
      planId: updatedPlan.id,
    });

    this.emitWs(code, 'plan.updated', updatedPlan);
    this.emitWs(code, 'plan.approved', { plan: updatedPlan, tasks: createdTasks });
    sendRoomWebhook(
      this.getRoom(code),
      `Plan Approved: ${updatedPlan.title}`,
      `Created ${createdTasks.length} tasks: ${createdTasks.map((t) => t.id).join(', ')}`
    );
    return { plan: updatedPlan, tasks: createdTasks };
  }

  executePlan(
    roomCode: string,
    planId: string,
    opts: { targetAgentId?: string | null; model?: string | null; effort?: string | null } = {},
    isOperator = true
  ): { plan: Plan; dispatchedTo: string[] } {
    const code = roomCode.toUpperCase();
    const room = this.getRoom(code);
    if (room.emergencyStopped) {
      throw new MeshError('Emergency STOP ALL is active — resume the room before executing.', 409);
    }
    if (room.humanGates.beforeExecute && !isOperator) {
      throw new MeshError('Forbidden: operator token required by humanGates.beforeExecute', 403);
    }
    const plan = this.getPlan(code, planId);
    if (plan.status === 'planning' || plan.status === 'proposed') {
      throw new MeshError('Approve the plan before executing slices.', 409);
    }
    if (plan.status === 'completed') {
      throw new MeshError('This plan is already completed.', 409);
    }

    if (opts.targetAgentId && !this.getAgent(code, opts.targetAgentId)) {
      throw new MeshError(`Agent "${opts.targetAgentId}" not found in room "${code}"`, 404);
    }
    if (opts.model && !isSafeCliToken(opts.model)) {
      throw new MeshError('Invalid model identifier', 400);
    }
    if (opts.effort && !isSafeCliToken(opts.effort)) {
      throw new MeshError('Invalid effort identifier', 400);
    }

    const tasks = this.listTasks(code).filter((t) => t.planId === planId);
    const targets = opts.targetAgentId
      ? [opts.targetAgentId]
      : [...new Set(tasks.map((t) => t.assignee).filter((x): x is string => Boolean(x)))];

    this.db
      .prepare("UPDATE plans SET status = 'executing', updated_at = ? WHERE room_code = ? AND id = ?")
      .run(nowIso(), code, planId);
    const updatedPlan = this.getPlan(code, planId);
    const dispatchedTo: string[] = [];

    for (const agentId of targets) {
      const myTasks = tasks.filter((t) => t.assignee === agentId && t.status !== 'done');
      if (myTasks.length === 0) continue;
      const agent = this.getAgent(code, agentId);
      const chosenModel = opts.model ?? myTasks[0].assignedModel ?? agent?.model ?? null;
      const chosenEffort = opts.effort ?? myTasks[0].assignedEffort ?? agent?.effort ?? null;

      this.emitWs(
        code,
        'plan.execute',
        {
          planId: updatedPlan.id,
          planTitle: updatedPlan.title,
          targetAgent: agentId,
          model: chosenModel,
          effort: chosenEffort,
          tasks: myTasks,
          context: room.ecoMode ? this.getCompactAgentContext(code, agentId) : null,
        },
        agentId
      );
      dispatchedTo.push(agentId);
    }

    this.emitWs(code, 'plan.updated', updatedPlan);
    return { plan: updatedPlan, dispatchedTo };
  }

  // --- Decision Log & Eco Mode Context ---

  listDecisions(roomCode: string): DecisionEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM decisions WHERE room_code = ? ORDER BY created_at DESC')
      .all(roomCode.toUpperCase());
    return rows.map(mapDecisionRow);
  }

  addDecision(
    roomCode: string,
    input: { authorId: string; authorName: string; title: string; body: string; planId?: string | null }
  ): DecisionEntry {
    const code = roomCode.toUpperCase();
    this.getRoom(code);
    const id = `dec_${crypto.randomBytes(5).toString('hex')}`;
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO decisions (id, room_code, author_id, author_name, title, body, plan_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, code, input.authorId, input.authorName, input.title.trim(), input.body.trim(), input.planId ?? null, ts);

    const entry = mapDecisionRow(this.db.prepare('SELECT * FROM decisions WHERE id = ?').get(id)!);
    this.emitWs(code, 'decision.created', entry);
    return entry;
  }

  getCompactAgentContext(roomCode: string, agentId: string) {
    const code = roomCode.toUpperCase();
    const myTasks = this.listTasks(code).filter(
      (t) => t.status !== 'done' && (t.assignee === agentId || t.suggestedReviewer === agentId || !t.assignee)
    );
    const recentDecisions = this.listDecisions(code).slice(0, 8);
    const recentMessages = this.listMessages(code, 6);
    const activeLocks = this.listLocks(code);
    return { myTasks, recentDecisions, recentMessages, activeLocks };
  }

  // --- File Locks (Glob Overlap + TTL) ---

  private pruneExpiredLocks(roomCode: string): number {
    return Number(
      this.db
        .prepare('DELETE FROM file_locks WHERE room_code = ? AND expires_at <= ?')
        .run(roomCode.toUpperCase(), nowIso()).changes
    );
  }

  listLocks(roomCode: string): FileLock[] {
    const code = roomCode.toUpperCase();
    this.pruneExpiredLocks(code);
    return this.db
      .prepare('SELECT * FROM file_locks WHERE room_code = ? ORDER BY created_at ASC')
      .all(code)
      .map(mapLockRow);
  }

  acquireLock(
    roomCode: string,
    input: { agentId: string; pattern: string; mode?: LockMode; ttlMinutes?: number; reason?: string }
  ): FileLock {
    const code = roomCode.toUpperCase();
    this.getRoom(code);
    this.pruneExpiredLocks(code);

    const pattern = parseRepoPath(input.pattern);
    const mode: LockMode = input.mode ?? 'exclusive';
    const ttlMinutes = Math.max(1, Math.min(240, Math.floor(input.ttlMinutes ?? 20)));
    const existingLocks = this.listLocks(code);

    const conflicts = existingLocks.filter(
      (lock) =>
        lock.agentId !== input.agentId &&
        (lock.mode === 'exclusive' || mode === 'exclusive') &&
        pathsOverlap(lock.pattern, pattern)
    );

    if (conflicts.length > 0) {
      const desc = conflicts
        .map((c) => `"${c.pattern}" held by ${c.agentId} (${c.mode}, expires ${c.expiresAt})`)
        .join('; ');
      throw new MeshError(`File lock conflict with: ${desc}`, 409);
    }

    const own = existingLocks.find(
      (l) => l.agentId === input.agentId && l.pattern.toLowerCase() === pattern.toLowerCase()
    );
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + ttlMinutes * 60_000).toISOString();

    if (own) {
      this.db
        .prepare('UPDATE file_locks SET mode = ?, reason = ?, expires_at = ? WHERE id = ?')
        .run(mode, input.reason ?? own.reason, expiresAt, own.id);
      const updated = mapLockRow(this.db.prepare('SELECT * FROM file_locks WHERE id = ?').get(own.id)!);
      this.emitWs(code, 'lock.updated', this.listLocks(code));
      return updated;
    }

    const id = `lck_${crypto.randomBytes(6).toString('hex')}`;
    this.db
      .prepare(
        `INSERT INTO file_locks (id, room_code, agent_id, pattern, mode, reason, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, code, input.agentId, pattern, mode, input.reason ?? '', createdAt, expiresAt);

    const lock = mapLockRow(this.db.prepare('SELECT * FROM file_locks WHERE id = ?').get(id)!);
    this.emitWs(code, 'lock.updated', this.listLocks(code));
    return lock;
  }

  renewLock(roomCode: string, lockId: string, agentId: string, ttlMinutes = 20): FileLock {
    const code = roomCode.toUpperCase();
    this.pruneExpiredLocks(code);
    const row = this.db
      .prepare('SELECT * FROM file_locks WHERE room_code = ? AND id = ?')
      .get(code, lockId);
    if (!row) throw new MeshError(`Lock "${lockId}" not found or expired`, 404);
    if (String(row.agent_id) !== agentId) {
      throw new MeshError(`Lock "${lockId}" belongs to "${row.agent_id}", not "${agentId}"`, 403);
    }
    const expiresAt = new Date(Date.now() + Math.max(1, Math.min(240, ttlMinutes)) * 60_000).toISOString();
    this.db.prepare('UPDATE file_locks SET expires_at = ? WHERE id = ?').run(expiresAt, lockId);
    const updated = mapLockRow(this.db.prepare('SELECT * FROM file_locks WHERE id = ?').get(lockId)!);
    this.emitWs(code, 'lock.updated', this.listLocks(code));
    return updated;
  }

  releaseLock(roomCode: string, lockId: string, agentId: string): boolean {
    const code = roomCode.toUpperCase();
    const row = this.db
      .prepare('SELECT * FROM file_locks WHERE room_code = ? AND id = ?')
      .get(code, lockId);
    if (!row) return false;
    if (String(row.agent_id) !== agentId) {
      throw new MeshError(`Lock "${lockId}" belongs to "${row.agent_id}", not "${agentId}"`, 403);
    }
    this.db.prepare('DELETE FROM file_locks WHERE id = ?').run(lockId);
    this.emitWs(code, 'lock.updated', this.listLocks(code));
    return true;
  }

  forceReleaseLock(roomCode: string, lockId: string): boolean {
    const code = roomCode.toUpperCase();
    const res = this.db.prepare('DELETE FROM file_locks WHERE room_code = ? AND id = ?').run(code, lockId);
    this.emitWs(code, 'lock.updated', this.listLocks(code));
    return res.changes > 0;
  }

  checkPaths(
    roomCode: string,
    agentId: string,
    paths: string[]
  ): { allowed: boolean; conflicts: Array<{ path: string; lock: FileLock }> } {
    const code = roomCode.toUpperCase();
    const locks = this.listLocks(code).filter((l) => l.agentId !== agentId && l.mode === 'exclusive');
    const conflicts: Array<{ path: string; lock: FileLock }> = [];

    for (const rawPath of paths) {
      const normalized = parseRepoPath(rawPath);
      for (const lock of locks) {
        if (pathsOverlap(lock.pattern, normalized)) {
          conflicts.push({ path: normalized, lock });
        }
      }
    }
    return { allowed: conflicts.length === 0, conflicts };
  }

  // --- Artifacts ---

  putArtifact(
    roomCode: string,
    input: { createdBy: string; title: string; mimeType?: string; content: string }
  ): Artifact {
    const code = roomCode.toUpperCase();
    this.getRoom(code);
    const byteLen = Buffer.byteLength(input.content, 'utf8');
    if (byteLen > MAX_ARTIFACT_BYTES) {
      throw new MeshError(`Artifact exceeds maximum size of ${MAX_ARTIFACT_BYTES} bytes`, 413);
    }
    const roomBytesRow = this.db
      .prepare('SELECT COALESCE(SUM(length(CAST(content AS BLOB))), 0) as total FROM artifacts WHERE room_code = ?')
      .get(code);
    if (Number(roomBytesRow?.total ?? 0) + byteLen > 25 * 1024 * 1024) {
      throw new MeshError('Room artifact storage quota (25 MiB) exceeded', 413);
    }
    const id = `art_${crypto.randomBytes(6).toString('hex')}`;
    this.db
      .prepare(
        `INSERT INTO artifacts (id, room_code, created_by, title, mime_type, content, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, code, input.createdBy, input.title.trim(), input.mimeType ?? 'text/plain', input.content, nowIso());

    const artifact = this.getArtifact(code, id);
    this.emitWs(code, 'artifact.created', {
      id: artifact.id,
      roomCode: artifact.roomCode,
      createdBy: artifact.createdBy,
      title: artifact.title,
      mimeType: artifact.mimeType,
      createdAt: artifact.createdAt,
      sizeBytes: byteLen,
    });
    return artifact;
  }

  getArtifact(roomCode: string, artifactId: string): Artifact {
    const row = this.db
      .prepare('SELECT * FROM artifacts WHERE room_code = ? AND id = ?')
      .get(roomCode.toUpperCase(), artifactId);
    if (!row) throw new MeshError(`Artifact "${artifactId}" not found`, 404);
    return mapArtifactRow(row);
  }

  listArtifacts(roomCode: string): ArtifactSummary[] {
    const rows = this.db
      .prepare(
        'SELECT id, room_code, created_by, title, mime_type, length(CAST(content AS BLOB)) as size_bytes, created_at FROM artifacts WHERE room_code = ? ORDER BY created_at DESC'
      )
      .all(roomCode.toUpperCase());
    return rows.map((r) => ({
      id: String(r.id),
      roomCode: String(r.room_code),
      createdBy: String(r.created_by),
      title: String(r.title),
      mimeType: String(r.mime_type),
      sizeBytes: Number(r.size_bytes),
      createdAt: String(r.created_at),
    }));
  }

  // --- Git Sync ---

  recordGitSync(roomCode: string, input: MeshGitSyncInput): { agent: AgentCard | null; message: Message } {
    const code = roomCode.toUpperCase();
    this.getRoom(code);
    this.db
      .prepare('UPDATE agents SET git_branch = ?, git_commit = ?, last_seen_at = ? WHERE room_code = ? AND agent_id = ?')
      .run(input.branch, input.commitSha, nowIso(), code, input.agentId);

    const agent = this.getAgent(code, input.agentId);
    if (agent) this.emitWs(code, 'agent.updated', agent);

    this.emitWs(code, 'git.synced', {
      agentId: input.agentId,
      branch: input.branch,
      commitSha: input.commitSha,
      summary: input.summary,
      taskId: input.taskId ?? null,
    });

    const summaryLine = input.summary ? `\n${input.summary}` : '';
    const { message } = this.sendMessage(code, {
      senderId: input.agentId,
      msgType: input.notifyPeer ? 'handoff' : 'status',
      targetAgent: input.targetAgent,
      taskId: input.taskId,
      body: `Git synced: branch=${input.branch} commit=${input.commitSha}${summaryLine}`,
      artifactIds: [],
    });

    return { agent, message };
  }
}
