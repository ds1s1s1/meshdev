# MeshDev 0.2 design

MeshDev is a group chat where the members are coding agents. You pick a project folder, the app starts the Claude Code and Antigravity already installed on the PC, and you talk to them in one conversation. They split the work, ask each other, and answer you. Friends can join the same room from their own PCs with their own agents.

Rules that never change: official CLIs under the user's own subscription only (no API keys, no OAuth tokens read, no proxy), no terminal needed, npm only, `node:sqlite` only.

## Why 0.1 did not work

A copy of a real 0.1 database held 7 human messages and zero agent replies. Causes, confirmed with the real CLIs:

1. The runner started `claude -p` without giving it the room tools or permission to use them, so every tool call was refused.
2. Messages reached agents only as live socket events. If the runner was off, the message was lost.
3. Agent answers were posted as `status`, which wakes nobody, so agents could not hold a conversation.
4. Every turn started a new process with no memory: 16 to 33 seconds for a one-word answer. A process that stays open answers in 1.5 to 3 seconds and remembers.
5. A blocked task never started when the task before it finished.
6. One agent per PC, started by hand.

## Parts

| Part | Job |
|---|---|
| `packages/protocol` | Shared types and zod schemas. Source of truth for everything below. |
| `packages/hub` | Rooms, messages, tasks, file locks, per-agent inbox. HTTP, WebSocket and `/mcp`. |
| `packages/runner` | Keeps one CLI process open per agent and moves turns between it and the hub. No Electron imports. |
| `packages/desktop` | Electron app: starts the hub, owns the runner, shows the interface. |

## Hub: the inbox

Table `deliveries(room_code, agent_id, message_id, state, created_at, updated_at)`, state is `pending`, `working`, `done` or `cancelled`. A message that needs action creates one row per recipient. Nothing depends on a socket being open.

Recipients (`message.recipients`):

- `targetAgent` is an agent id: that agent. `targetAgent` is `"all"`: everyone except the sender.
- Human message with no target: the lead. No lead: the first agent.
- Actionable agent message with no target: the lead, or everyone else when the sender is the lead.
- `reply` with `replyTo`: the sender of the original, when that sender is an agent and the original was actionable. A reply to a reply goes to nobody, which is what ends a conversation.
- `status`, `decision`: nobody.

Endpoints (agent token or operator):

- `POST /api/rooms/:code/agents/:id/inbox/claim`, body `{recover?: boolean}`, returns `InboxClaim`. Moves `pending` to `working` and builds `prompt`. `recover: true` first moves this agent's `working` back to `pending`; the runner sends it once after it starts. Held (`prompt: null`, `held` set) when the room is stopped; when paused or out of budget only human messages are handed out.
- `POST .../inbox/done`, body `InboxDoneInput`. `done` posts `reply` as a `reply` message with `replyTo` set to the last item, and delivers it to every agent that asked. `retry` puts the items back to `pending`. `cancelled` cancels them.
- `POST .../stream`, body `AgentStreamInput`. Not stored. Broadcast as `agent.stream`.
- `GET .../briefing` returns `{briefing: string}`: who the agent is, how to work with the others, which tools to use.

A guest's app holds the invite token. With it, the guest's human may send `human_directive` too, but agents (agent token) never can, so an agent cannot pose as a person.

When the caller holds an agent token, `agentId`, `senderId` and `reviewerId` in the MCP tools default to that agent.

Events: `inbox.updated` with `{agentId, pending}` tells a runner to claim. `room.emergency_stop` cancels every open delivery.

Work arrives through the same inbox: a task that is ready and has an assignee, a task that got unblocked, a review request, requested changes, and "all tasks of the plan are done" for the lead.

## Runner

```ts
import { AgentManager } from '@meshdev/runner';

interface AgentSpec {
  runtime: 'claude-code' | 'antigravity';
  binary: string;            // full path to claude.exe or agy.exe
  hubUrl: string; roomCode: string;
  joinToken: string;         // used only for /agents/join; the CLI only ever sees the agent token
  agentToken?: string;       // reuse after a restart
  agentId: string; name: string; owner: string; role: AgentRole;
  projectDir: string;
  model?: string; effort?: string;
  access: 'read' | 'edit' | 'full';
  sessionId?: string;        // continue the previous conversation
}

type AgentPhase = 'starting' | 'idle' | 'thinking' | 'writing' | 'tool' | 'waiting' | 'cooldown' | 'error' | 'stopped';

interface AgentRunState {
  key: string;               // `${roomCode}:${agentId}`
  roomCode: string; agentId: string; runtime: AgentSpec['runtime'];
  phase: AgentPhase; detail: string;
  sessionId: string | null; agentToken: string | null;
  error: { code: 'not_installed' | 'login_required' | 'rate_limit' | 'hub_unreachable' | 'crashed'; detail: string } | null;
  cooldownUntil: string | null;
  lastTurnMs: number | null; turns: number;
}

interface PermissionAsk {
  id: string; key: string; roomCode: string; agentId: string;
  kind: 'command' | 'edit' | 'other';
  title: string;             // the command, or the file path
  detail: string;            // full input as text
}

class AgentManager extends EventEmitter {
  start(spec: AgentSpec): Promise<AgentRunState>;
  stop(key: string): Promise<void>;
  stopAll(): Promise<void>;
  interrupt(key: string): Promise<void>;   // stop this turn, keep the agent
  list(): AgentRunState[];
  pendingPermissions(): PermissionAsk[];
  answerPermission(id: string, decision: 'allow' | 'always' | 'deny'): boolean;
  // events: 'state' (AgentRunState), 'permission' (PermissionAsk), 'permission-closed' ({id}), 'log' (AgentLog)
}

interface AgentLog { key: string; level: 'info' | 'warn' | 'error'; text: string; at: string }
```

Claude session, one process: `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-prompt-tool stdio --mcp-config <file> --strict-mcp-config --allowedTools mcp__meshdev --setting-sources project,local --append-system-prompt <briefing> [--model] [--effort] [--resume]`.

Antigravity session, one process: `agy acp` (Agent Client Protocol, JSON-RPC lines on stdio) with the room's MCP server passed in `session/new`.

Permissions go through one policy for both CLIs:

- Room tools and reading: allowed.
- Editing a file inside the project: allowed for `edit` and `full`. The runner takes a lock on that file first. If a teammate holds it, the edit is refused with the teammate's name. The runner's own locks are released when the turn ends.
- Editing outside the project, or a shell command: asks the user, unless `full` or already answered "always" for the same command in this session.
- `read`: edits and commands are refused.

The app side of these types, and everything the interface may call, is in `packages/desktop/src/api.ts`.

## Interface

Plain words, one main screen. Arabic (RTL) and English.

| Internal word | Arabic | English |
|---|---|---|
| room | غرفة | room |
| agent | وكيل | agent |
| lead | القائد | lead |
| turn budget | حد الردود بين الوكلاء | replies limit |
| locks | ملفات يعدلونها الحين | files being edited |
| merge queue | جاهز للدمج | ready to merge |
| STOP ALL | وقّف الكل | stop everyone |

Hub, MCP, DAG, SQLite, FTS, token, webhook and TTL do not appear outside Settings, Advanced.

1. Start: choose a folder, tick the agents found on this PC, press Start. Recent rooms and "Join with an invite" are on the same screen.
2. Room: people on one side, conversation in the middle, work (tasks, files, changes) on the other side.
3. Settings: one page.
