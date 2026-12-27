import type { AgentLog, AgentRunState, MeshApi, PermissionAsk } from './api.js';

/** Methods of MeshApi that ask the main process something. The channel name is the method name. */
export type Call = {
  [K in keyof MeshApi]: MeshApi[K] extends (...args: never[]) => Promise<unknown> ? K : never;
}[keyof MeshApi];

/** What the main process sends without being asked. The channel is `event:` and the key. */
export interface Events {
  windowMaximized: boolean;
  agentState: AgentRunState;
  permission: PermissionAsk;
  permissionClosed: { id: string };
  agentLog: AgentLog;
  toolsChanged: undefined;
  openRoom: { roomCode: string };
  tunnel: { status: 'starting' | 'ready' | 'stopped'; url?: string };
}

export type Emit = <K extends keyof Events>(event: K, payload: Events[K]) => void;
