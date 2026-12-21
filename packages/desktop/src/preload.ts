import { contextBridge, ipcRenderer } from 'electron';

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

contextBridge.exposeInMainWorld('meshdev', {
  // Window controls
  minimize: () => ipcRenderer.invoke('window:minimize'),
  maximize: () => ipcRenderer.invoke('window:maximize'),
  close: () => ipcRenderer.invoke('window:close'),
  isMaximized: () => ipcRenderer.invoke('window:is-maximized'),

  // Config & Multi-room persistence
  getConfig: () => ipcRenderer.invoke('config:get'),
  saveConfig: (patch: Record<string, unknown>) => ipcRenderer.invoke('config:save', patch),

  // Embedded Hub (Host)
  startLocalHub: (opts?: { port?: number; bindAll?: boolean }) => ipcRenderer.invoke('hub:start', opts ?? {}),
  stopLocalHub: () => ipcRenderer.invoke('hub:stop'),
  getHubStatus: () => ipcRenderer.invoke('hub:status'),
  createRoom: (opts: { name?: string; mode?: string; turnBudget?: number }) =>
    ipcRenderer.invoke('hub:create-room', opts),

  // Magic Invite + Offline QR SVG
  encodeInvite: (payload: { hubUrl: string; roomCode: string; token: string; roomName?: string }) =>
    ipcRenderer.invoke('invite:encode', payload),
  decodeInvite: (rawText: string) => ipcRenderer.invoke('invite:decode', rawText),
  generateQrSvg: (text: string) => ipcRenderer.invoke('invite:qr', text),

  // System detection, Health Doctor & Cloudflare Tunnel
  detectSystem: () => ipcRenderer.invoke('system:detect'),
  runDoctor: (opts: { hubUrl: string; roomCode?: string; token?: string; projectDir?: string; role?: string | null }) =>
    ipcRenderer.invoke('doctor:run', opts),
  startTunnel: (port?: number) => ipcRenderer.invoke('tunnel:start', port),
  stopTunnel: () => ipcRenderer.invoke('tunnel:stop'),
  openExternal: (url: string) => ipcRenderer.invoke('system:open-external', url),
  openFolder: (dir: string) => ipcRenderer.invoke('system:open-folder', dir),
  saveReportFile: (opts: { defaultName: string; content: string; format: 'md' | 'html' }) =>
    ipcRenderer.invoke('report:save', opts),

  // One-click zero-terminal setup
  pickProjectFolder: () => ipcRenderer.invoke('dialog:pick-folder'),
  setupClaudeProject: (opts: {
    projectDir: string;
    hubUrl: string;
    roomCode: string;
    token: string;
    agentToken?: string;
    agentId?: string;
    owner?: string;
    installGitHook?: boolean;
  }) => ipcRenderer.invoke('setup:claude', opts),
  setupAntigravityPlugin: (opts: {
    hubUrl: string;
    roomCode: string;
    token: string;
    agentToken?: string;
    agentId?: string;
    owner?: string;
  }) => ipcRenderer.invoke('setup:antigravity', opts),

  // Zero-terminal Git Operations
  gitStatus: (projectDir: string) => ipcRenderer.invoke('git:status', projectDir),
  gitCreateBranch: (projectDir: string, owner: string, taskId: string) =>
    ipcRenderer.invoke('git:branch', { projectDir, owner, taskId }),
  gitCommitPush: (projectDir: string, message: string) =>
    ipcRenderer.invoke('git:commit-push', { projectDir, message }),
  gitFetch: (projectDir: string) => ipcRenderer.invoke('git:fetch', projectDir),
  gitDiff: (projectDir: string, branch: string) => ipcRenderer.invoke('git:diff', { projectDir, branch }),
  gitCheckpoint: (projectDir: string, label?: string) => ipcRenderer.invoke('git:checkpoint', { projectDir, label }),
  gitRollback: (projectDir: string) => ipcRenderer.invoke('git:rollback', projectDir),
  gitMerge: (projectDir: string, branch: string, dryRun?: boolean) =>
    ipcRenderer.invoke('git:merge', { projectDir, branch, dryRun }),

  // Integrated Agent Runner V2
  startAgentRunner: (opts: {
    mode: 'claude' | 'antigravity' | 'antigravity-notify';
    hubUrl: string;
    roomCode: string;
    token: string;
    agentId: string;
    projectDir?: string;
    sessionId?: string;
    model?: string;
    effort?: string;
    autoCheckpoint?: boolean;
  }) => ipcRenderer.invoke('agent:start', opts),
  stopAgentRunner: () => ipcRenderer.invoke('agent:stop'),
  emergencyStopLocal: (reason?: string) => ipcRenderer.invoke('agent:emergency-stop', reason),
  getAgentRunnerStatus: () => ipcRenderer.invoke('agent:status'),
  launchClaudeWindow: (opts: {
    projectDir: string;
    hubUrl: string;
    roomCode: string;
    token: string;
    agentId: string;
    owner: string;
    model?: string;
    effort?: string;
  }) => ipcRenderer.invoke('agent:launch-claude', opts),

  // Notifications
  notify: (payload: { title: string; body: string }) => ipcRenderer.invoke('system:notify', payload),

  // Event subscriptions
  onAgentLog: (cb: (entry: unknown) => void) => subscribe('event:agent-log', cb),
  onAgentStatus: (cb: (status: unknown) => void) => subscribe('event:agent-status', cb),
  onTunnelEvent: (cb: (ev: unknown) => void) => subscribe('event:tunnel', cb),
  onWindowMaximized: (cb: (maximized: boolean) => void) => subscribe('event:window-maximized', cb),
});
