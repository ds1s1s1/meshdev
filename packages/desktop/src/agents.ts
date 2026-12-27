import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentManager } from '@meshdev/runner';
import type { AgentLog, AgentRunState, LocalAgent, MeshApi, NewAgent, PermissionAsk, Runtime } from './api.js';
import { takeSnapshot } from './git-ops.js';
import { hubRequest, hubSnapshot } from './hub-client.js';
import type { Emit } from './ipc.js';
import { say, UserError } from './messages.js';
import { agentIdFor, agentNameFor } from './names.js';
import type { Store, StoredAgent, StoredRoom } from './store.js';
import { CLI_OF, findTool, startThroughCmd } from './tools.js';

/** The open room, with what this PC needs to talk to its hub. */
export interface Seat {
  room: StoredRoom;
  hubUrl: string;
  token: string;
}

export function requireFolder(dir: string): string {
  if (!dir) throw new UserError(say('اختر مجلد المشروع أول.', 'Choose a project folder first.'));
  if (!path.isAbsolute(dir) || !fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new UserError(say(`المجلد ${dir} مو موجود.`, `The folder ${dir} does not exist.`));
  }
  return dir;
}

export function toLocalAgent({ sealedToken: _token, sessionId: _session, ...agent }: StoredAgent): LocalAgent {
  return agent;
}

/** The agents of this PC in the open room: which exist, how they start, and what is remembered about them. */
export class Agents {
  seat: Seat | null = null;
  private readonly manager = new AgentManager();
  private readonly remembered = new Map<string, string>();

  constructor(
    private readonly store: Store,
    private readonly stateDir: string,
    emit: Emit
  ) {
    this.manager.on('state', (state: AgentRunState) => {
      this.remember(state);
      emit('agentState', state);
    });
    this.manager.on('permission', (ask: PermissionAsk) => emit('permission', ask));
    this.manager.on('permission-closed', (ev: { id: string }) => emit('permissionClosed', ev));
    this.manager.on('log', (log: AgentLog) => emit('agentLog', log));
  }

  /** Keeps the token and the conversation, so the agent is the same one after a restart. */
  private remember({ key, roomCode, agentId, agentToken, sessionId }: AgentRunState): void {
    const latest = `${agentToken}|${sessionId}`;
    if (this.remembered.get(key) === latest) return;
    const agent = this.store.room(roomCode)?.agents.find((a) => a.agentId === agentId);
    if (!agent) return;
    if (agentToken) agent.sealedToken = this.store.seal(agentToken);
    if (sessionId) agent.sessionId = sessionId;
    try {
      this.store.save();
      this.remembered.set(key, latest);
    } catch (err) {
      console.error('[meshdev] could not save agent state:', err);
    }
  }

  private here(): Seat {
    if (!this.seat) throw new UserError(say('افتح غرفة أول.', 'Open a room first.'));
    return this.seat;
  }

  private mine(agentId: string): StoredAgent {
    const agent = this.here().room.agents.find((a) => a.agentId === agentId);
    if (!agent) throw new UserError(say('هذا الوكيل مو على جهازك.', 'This agent is not on this PC.'));
    return agent;
  }

  private key(agentId: string): string {
    return `${this.here().room.roomCode}:${agentId}`;
  }

  /** Adds agents to the open room and starts them. Resolves before they are ready. */
  async add(inputs: NewAgent[]): Promise<StoredAgent[]> {
    if (inputs.length === 0) return [];
    const { room, hubUrl, token } = this.here();
    const { ownerName } = this.store.data;
    const others = (await hubSnapshot(hubUrl, token, room.roomCode)).agents;
    const added = inputs.map((input) => {
      const ids = [...others, ...room.agents].map((a) => a.agentId);
      const names = [...others, ...room.agents].map((a) => a.name);
      if (input.agentId && ids.includes(input.agentId)) {
        throw new UserError(say(`الاسم ${input.agentId} مستخدم في الغرفة.`, `The id ${input.agentId} is already used in this room.`));
      }
      const agent: StoredAgent = {
        agentId: input.agentId || agentIdFor(ownerName, input.runtime, ids),
        name: input.name || agentNameFor(ownerName, input.runtime, names),
        runtime: input.runtime,
        role: input.role ?? 'general',
        model: input.model ?? '',
        effort: input.effort ?? '',
        access: input.access ?? 'edit',
        projectDir: requireFolder(input.projectDir || room.projectDir),
        autoStart: true,
      };
      room.agents.push(agent);
      return agent;
    });
    // A room from version 0.1 may have no folder yet.
    if (!room.projectDir) room.projectDir = added[0].projectDir;
    this.store.save();
    added.forEach((agent) => this.run(agent));
    return added;
  }

  async start(input: NewAgent): Promise<LocalAgent> {
    const saved = this.here().room.agents.find((a) => a.agentId === input.agentId);
    if (!saved) return toLocalAgent((await this.add([input]))[0]);
    const { name, role, model, effort, access, projectDir } = input;
    const given = Object.entries({ name, role, model, effort, access, projectDir }).filter(([, value]) => value !== undefined);
    Object.assign(saved, Object.fromEntries(given), { autoStart: true });
    requireFolder(saved.projectDir);
    this.store.save();
    this.run(saved);
    return toLocalAgent(saved);
  }

  /** Starts every agent of the room that was on, except the ones already running. */
  startSaved(): void {
    const running = new Set(this.list().filter((s) => s.phase !== 'stopped' && s.phase !== 'error').map((s) => s.agentId));
    for (const agent of this.here().room.agents) {
      if (agent.autoStart && !running.has(agent.agentId)) this.run(agent);
    }
  }

  /** An agent that is already running starts over with the new settings. */
  private run(agent: StoredAgent): void {
    const { room, hubUrl, token } = this.here();
    const cli = CLI_OF[agent.runtime];
    // When it is missing, the runner reports "not installed" for the place the official installer uses.
    let command = findTool(cli) ?? { file: path.join(os.homedir(), '.local', 'bin', `${cli}.exe`), args: [] };
    if (cli === 'agy' && fs.existsSync(command.file)) command = startThroughCmd(command);
    this.manager
      .start({
        runtime: agent.runtime,
        binary: command.file,
        binaryArgs: command.args,
        hubUrl,
        roomCode: room.roomCode,
        joinToken: token,
        agentToken: this.store.unseal(agent.sealedToken) || undefined,
        agentId: agent.agentId,
        name: agent.name,
        owner: this.store.data.ownerName || os.userInfo().username,
        role: agent.role,
        projectDir: agent.projectDir,
        model: agent.model || undefined,
        effort: agent.effort || undefined,
        access: agent.access,
        sessionId: agent.sessionId,
        stateDir: path.join(this.stateDir, room.roomCode, agent.agentId),
        beforeTurn:
          agent.access === 'read'
            ? undefined
            : () => takeSnapshot(agent.projectDir, say(`قبل رد ${agent.name}`, `Before ${agent.name} replied`)),
      })
      .catch((err: unknown) => console.error('[meshdev] agent did not start:', err));
  }

  async stop(agentId: string): Promise<void> {
    this.mine(agentId).autoStart = false;
    this.store.save();
    await this.manager.stop(this.key(agentId));
  }

  async interrupt(agentId: string): Promise<void> {
    await this.manager.interrupt(this.key(this.mine(agentId).agentId));
  }

  async interruptAll(): Promise<void> {
    await Promise.allSettled((this.seat?.room.agents ?? []).map((agent) => this.interrupt(agent.agentId)));
  }

  async remove(agentId: string): Promise<void> {
    const { room, hubUrl, token } = this.here();
    const agent = this.mine(agentId);
    await this.manager.stop(this.key(agentId));
    const auth = room.isHost ? token : this.store.unseal(agent.sealedToken);
    room.agents = room.agents.filter((a) => a !== agent);
    this.store.save();
    if (!auth) return;
    // The agent is gone from this PC either way. The room shows it as offline if this fails.
    await hubRequest(hubUrl, auth, `${encodeURIComponent(room.roomCode)}/agents/${encodeURIComponent(agentId)}`, 'DELETE').catch((err: unknown) =>
      console.error('[meshdev] could not remove the agent from the room:', err)
    );
  }

  async update(agentId: string, patch: Parameters<MeshApi['updateAgent']>[1]): Promise<LocalAgent> {
    const agent = this.mine(agentId);
    Object.assign(agent, patch);
    this.store.save();
    if (this.list().some((s) => s.agentId === agentId)) this.run(agent);
    return toLocalAgent(agent);
  }

  /** Runs again the agents that stopped because nobody was signed in. */
  afterSignIn(runtime: Runtime): void {
    if (!this.seat) return;
    for (const state of this.list()) {
      const agent = this.seat.room.agents.find((a) => a.agentId === state.agentId && a.runtime === runtime);
      if (agent && state.error?.code === 'login_required') void this.start({ runtime, agentId: agent.agentId }).catch(console.error);
    }
  }

  list(): AgentRunState[] {
    return this.seat ? this.manager.list().filter((s) => s.roomCode === this.seat?.room.roomCode) : [];
  }

  permissions(): PermissionAsk[] {
    return this.manager.pendingPermissions();
  }

  answer(id: string, decision: 'allow' | 'always' | 'deny'): boolean {
    return this.manager.answerPermission(id, decision);
  }

  async leave(): Promise<void> {
    this.seat = null;
    await this.manager.stopAll();
  }
}
