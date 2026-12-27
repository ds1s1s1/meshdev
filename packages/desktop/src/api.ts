/**
 * The whole surface between the interface and the app. `preload.ts` exposes it as `window.meshdev`.
 * Room data (messages, tasks, people) does not pass through here: the interface reads it from the hub
 * over HTTP and WebSocket, using the `hubUrl` and `token` in `OpenRoom`.
 */
import type { AgentRole } from '@meshdev/protocol';
import type { AgentLog, AgentPhase, AgentRunState, PermissionAsk } from '@meshdev/runner';

export type { AgentLog, AgentPhase, AgentRunState, PermissionAsk };

export type Runtime = 'claude-code' | 'antigravity';
export type Access = 'read' | 'edit' | 'full';

export interface LocalAgent {
  agentId: string;
  name: string;
  runtime: Runtime;
  role: AgentRole;
  /** Empty means the CLI's own default. */
  model: string;
  effort: string;
  access: Access;
  projectDir: string;
  /** Start it when the room opens. False after the user turns it off. */
  autoStart: boolean;
}

/** `agentId` and `name` are made from the owner and the runtime when missing. */
export type NewAgent = Pick<LocalAgent, 'runtime'> & Partial<Omit<LocalAgent, 'runtime' | 'autoStart'>>;

export interface SavedRoom {
  roomCode: string;
  roomName: string;
  isHost: boolean;
  projectDir: string;
  lastOpenedAt: string;
  agents: LocalAgent[];
}

export interface OpenRoom extends SavedRoom {
  hubUrl: string;
  /** Operator token for the host, invite token for a guest. */
  token: string;
  ownerName: string;
}

export interface Prefs {
  lang: 'ar' | 'en';
  ownerName: string;
  muted: boolean;
}

export interface ToolStatus {
  installed: boolean;
  version: string;
  path: string;
  /** False when the CLI is installed but nobody is signed in. Missing when it was not checked. */
  signedIn?: boolean;
}
export type Tools = Record<'claude' | 'agy' | 'git' | 'node' | 'tailscale' | 'cloudflared', ToolStatus>;

export type InstallableTool = 'claude' | 'agy' | 'git' | 'cloudflared';

export interface Invite {
  code: string;
  qrSvg: string;
  url: string;
  /** How far the link works: this PC only, same network, Tailscale, or anywhere. */
  reach: 'local' | 'lan' | 'tailscale' | 'internet';
}

export interface FileDiff {
  path: string;
  added: number;
  removed: number;
  diff: string[];
}
export interface GitDiff {
  ok: boolean;
  branch: string;
  files: FileDiff[];
  error?: string;
}
export interface GitStatus {
  isRepo: boolean;
  branch: string;
  commitSha: string;
  dirtyCount: number;
  hasRemote: boolean;
}
export interface Snapshot {
  id: string;
  label: string;
  at: string;
}
export interface Result {
  ok: boolean;
  /** Plain sentence for the user, already in the current language. */
  message: string;
}

type Off = () => void;

export interface MeshApi {
  minimize(): Promise<void>;
  maximize(): Promise<void>;
  close(): Promise<void>;
  isMaximized(): Promise<boolean>;
  onWindowMaximized(cb: (maximized: boolean) => void): Off;

  getPrefs(): Promise<Prefs>;
  savePrefs(patch: Partial<Prefs>): Promise<Prefs>;
  /** Cached; pass true after the user installs something. */
  getTools(refresh?: boolean): Promise<Tools>;
  pickFolder(): Promise<string | null>;
  /** Opens the Windows package manager in its own window, where the user sees what it installs. */
  installTool(tool: InstallableTool): Promise<Result>;
  /** That window is gone, so getTools has a new answer. */
  onToolsChanged(cb: () => void): Off;
  appVersion(): Promise<string>;
  /** Asks GitHub for the newest release. Runs only when the user presses the button. */
  checkUpdate(): Promise<Result & { url?: string }>;

  listRooms(): Promise<SavedRoom[]>;
  /** Starts the hub, makes the room, saves it and starts the agents. Resolves as soon as the room can be shown. */
  createRoom(opts: { projectDir: string; roomName?: string; ownerName: string; agents: NewAgent[] }): Promise<OpenRoom>;
  /** Rejects with a plain message when the invite is wrong or the host cannot be reached. */
  joinRoom(opts: { invite: string; projectDir: string; ownerName: string; agents: NewAgent[] }): Promise<OpenRoom>;
  openRoom(roomCode: string): Promise<OpenRoom>;
  /** Stops this PC's agents and goes back to the start screen. The room stays saved. */
  leaveRoom(): Promise<void>;
  /** Takes the room off the list. A room of this PC is also deleted with its messages. Project files stay. */
  forgetRoom(roomCode: string): Promise<void>;
  /** The user picked a room in the tray menu. */
  onOpenRoom(cb: (ev: { roomCode: string }) => void): Off;

  // Agents on this PC, in the open room.
  startAgent(agent: NewAgent): Promise<LocalAgent>;
  stopAgent(agentId: string): Promise<void>;
  /** Stop the current turn, keep the agent on. */
  interruptAgent(agentId: string): Promise<void>;
  removeAgent(agentId: string): Promise<void>;
  updateAgent(agentId: string, patch: Partial<Pick<LocalAgent, 'name' | 'role' | 'model' | 'effort' | 'access'>>): Promise<LocalAgent>;
  listAgents(): Promise<AgentRunState[]>;
  /** Opens the official sign-in for that CLI in its own window. */
  signIn(runtime: Runtime): Promise<Result>;
  pendingPermissions(): Promise<PermissionAsk[]>;
  answerPermission(id: string, decision: 'allow' | 'always' | 'deny'): Promise<boolean>;
  onAgentState(cb: (state: AgentRunState) => void): Off;
  onPermission(cb: (ask: PermissionAsk) => void): Off;
  onPermissionClosed(cb: (ev: { id: string }) => void): Off;
  onAgentLog(cb: (log: AgentLog) => void): Off;

  /** Host only. */
  getInvite(): Promise<Invite>;
  /** Host only. The old invite stops working, and people and agents that came in with it are out. */
  renewInvite(): Promise<Invite>;
  startTunnel(): Promise<Result>;
  stopTunnel(): Promise<void>;
  onTunnel(cb: (ev: { status: 'starting' | 'ready' | 'stopped'; url?: string }) => void): Off;

  /** Where a dropped or pasted file is on this PC. Empty for one that only exists in memory. */
  pathOf(file: File): string;
  /** Puts a file where the agents can read it, and returns its path inside the project. */
  attachFile(file: { name: string; path?: string; data?: Uint8Array }): Promise<string>;

  gitStatus(projectDir: string): Promise<GitStatus>;
  /** Starts tracking changes in a folder without Git, so they can be shown and undone. */
  gitInit(projectDir: string): Promise<Result>;
  /** Uncommitted changes in the folder, new files included. */
  gitWorkingDiff(projectDir: string): Promise<GitDiff>;
  gitDiff(projectDir: string, branch: string): Promise<GitDiff>;
  gitCommitPush(projectDir: string, message: string): Promise<Result>;
  gitFetch(projectDir: string): Promise<Result>;
  gitMerge(projectDir: string, branch: string, dryRun?: boolean): Promise<Result>;
  /** Saved states of the folder, newest first. Taken before each turn that may edit files. */
  gitSnapshots(projectDir: string): Promise<Snapshot[]>;
  gitRestore(projectDir: string, id: string): Promise<Result>;

  runDoctor(): Promise<{ checks: { id: string; status: 'ok' | 'warn' | 'fail'; label: string; detail: string; fix: string }[] }>;
  /** For people who also want the room inside their own Claude Code or Antigravity window. */
  connectEditor(runtime: Runtime): Promise<Result>;
  saveReportFile(opts: { defaultName: string; content: string; format: 'md' | 'html' }): Promise<Result>;
  openFolder(dir: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  notify(payload: { title: string; body: string }): Promise<void>;
}
