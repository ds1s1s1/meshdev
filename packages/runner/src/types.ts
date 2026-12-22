import type { AgentRole } from '@meshdev/protocol';

export interface AgentSpec {
  runtime: 'claude-code' | 'antigravity';
  /** Full path to claude.exe or agy.exe. */
  binary: string;
  /** Extra arguments placed before ours, e.g. the script path when `binary` is node. */
  binaryArgs?: string[];
  hubUrl: string;
  roomCode: string;
  /** Only used to join the room. The CLI process only ever sees the agent token. */
  joinToken: string;
  /** Token from an earlier run, so the agent keeps its identity after a restart. */
  agentToken?: string;
  agentId: string;
  name: string;
  owner: string;
  role: AgentRole;
  projectDir: string;
  model?: string;
  effort?: string;
  access: 'read' | 'edit' | 'full';
  /** Continue this conversation if the CLI still has it. */
  sessionId?: string;
  /** Private folder for the generated MCP config file. */
  stateDir: string;
  /** Called before a turn that may edit files. */
  beforeTurn?: () => Promise<void>;
}

export type AgentPhase =
  | 'starting'
  | 'idle'
  | 'thinking'
  | 'writing'
  | 'tool'
  | 'waiting'
  | 'cooldown'
  | 'error'
  | 'stopped';

export interface AgentRunState {
  /** `${roomCode}:${agentId}` */
  key: string;
  roomCode: string;
  agentId: string;
  runtime: AgentSpec['runtime'];
  phase: AgentPhase;
  /** Short description of the current action. */
  detail: string;
  sessionId: string | null;
  agentToken: string | null;
  error: {
    code: 'not_installed' | 'login_required' | 'rate_limit' | 'hub_unreachable' | 'crashed';
    detail: string;
  } | null;
  cooldownUntil: string | null;
  lastTurnMs: number | null;
  turns: number;
}

export interface PermissionAsk {
  id: string;
  key: string;
  roomCode: string;
  agentId: string;
  kind: 'command' | 'edit' | 'other';
  /** The command, or the file path. */
  title: string;
  /** Full input as text. */
  detail: string;
}

export interface AgentLog {
  key: string;
  level: 'info' | 'warn' | 'error';
  text: string;
  at: string;
}
