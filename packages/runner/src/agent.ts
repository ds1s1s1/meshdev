import { randomUUID } from 'node:crypto';
import type { EventEmitter } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AgentCard, AgentStreamInput, FileLock, InboxClaim, InboxDoneInput } from '@meshdev/protocol';
import { openAntigravity } from './antigravity.js';
import { openClaude } from './claude.js';
import { errorText, Hub, HubError, type RoomEvent } from './hub.js';
import { describeInput, judge, type ToolRequest, type Verdict } from './policy.js';
import { RunnerError } from './process.js';
import type { Session, TurnResult } from './session.js';
import type { AgentLog, AgentPhase, AgentRunState, AgentSpec, PermissionAsk } from './types.js';

export interface ManagerEvents {
  state: [AgentRunState];
  permission: [PermissionAsk];
  'permission-closed': [{ id: string }];
  log: [AgentLog];
}

type Decision = 'allow' | 'always' | 'deny';
type Limit = Extract<TurnResult, { kind: 'limit' }>;

const MAX_TEXT = 60_000;
const STREAM_INTERVAL_MS = 200;
const MAX_CRASHES = 3;
const INTERRUPT_GRACE_MS = 5000;
const LOCK_MINUTES = 30;
/** Used when a CLI says the limit is reached but not until when. */
const UNKNOWN_LIMIT_MS = 15 * 60_000;
const CLI_NAME = { 'claude-code': 'Claude Code', antigravity: 'Antigravity' } as const;

interface Turn {
  id: string;
  interrupted: boolean;
  text: string;
  openAsks: number;
  /** Reserved files, and when to reserve them again. */
  locks: Map<string, { id: string; renewAt: number }>;
  stream: TurnStream;
}

/** Sends the newest state of a turn to the room, one request at a time. */
class TurnStream {
  private next: Omit<AgentStreamInput, 'turnId' | 'seq'> | null = null;
  private sending: Promise<void> | null = null;
  private seq = 0;

  constructor(
    private readonly turnId: string,
    private readonly post: (body: AgentStreamInput) => Promise<unknown>
  ) {}

  push(phase: AgentStreamInput['phase'], text: string, detail: string): Promise<void> {
    this.next = { phase, text: text.slice(0, MAX_TEXT), detail: detail.slice(0, 200) };
    this.sending ??= this.sendAll();
    return this.sending;
  }

  private async sendAll(): Promise<void> {
    while (this.next) {
      const body = this.next;
      this.next = null;
      // A lost update is replaced by the next one.
      await this.post({ ...body, turnId: this.turnId, seq: this.seq++ }).catch(() => {});
      if (body.phase === 'end') break;
      await sleep(STREAM_INTERVAL_MS);
    }
    this.sending = null;
  }
}

/** Keeps one CLI conversation open and feeds it from the agent's inbox, one turn at a time. */
export class Agent {
  readonly state: AgentRunState;
  readonly asks = new Map<string, { ask: PermissionAsk; close: (decision: Decision | null) => void }>();
  private readonly hub: Hub;
  private readonly halt = new AbortController();
  private readonly always = new Set<string>();
  private session: Session | null = null;
  private turn: Turn | null = null;
  private finished: Promise<void> = Promise.resolve();
  private settled: () => void = () => {};
  private wakeUp: () => void = () => {};
  private awake = false;
  private interrupts = 0;
  private crashes = 0;
  private lastCrash = '';
  private limitedUntil = 0;
  /** The conversation has seen nothing of this room yet. */
  private fresh = true;
  private givenBriefing = '';
  private newBriefing = '';

  constructor(
    private readonly spec: AgentSpec,
    private readonly events: EventEmitter<ManagerEvents>
  ) {
    this.hub = new Hub(spec.hubUrl, spec.roomCode);
    this.state = {
      key: `${spec.roomCode}:${spec.agentId}`,
      roomCode: spec.roomCode,
      agentId: spec.agentId,
      runtime: spec.runtime,
      phase: 'starting',
      detail: '',
      sessionId: spec.sessionId ?? null,
      agentToken: spec.agentToken ?? null,
      error: null,
      cooldownUntil: null,
      lastTurnMs: null,
      turns: 0,
    };
  }

  /** Resolves once the agent is ready for messages, or when something is in the way. */
  async start(): Promise<AgentRunState> {
    if (!this.halt.signal.aborted) {
      const settled = new Promise<void>((resolve) => (this.settled = resolve));
      this.emitState();
      this.finished = this.run();
      await settled;
    }
    return { ...this.state };
  }

  async stop(): Promise<void> {
    this.halt.abort();
    this.wake();
    await this.finished;
    this.update({ phase: 'stopped', detail: '', error: null, cooldownUntil: null });
  }

  /** Stops the current turn. Resolves when it has ended. */
  async interrupt(): Promise<void> {
    this.interrupts++;
    const { turn, session } = this;
    if (!turn) return;
    turn.interrupted = true;
    session?.interrupt();
    const deadline = Date.now() + INTERRUPT_GRACE_MS;
    while (this.turn === turn && !this.halt.signal.aborted) {
      // A CLI that ignores the request is closed. The conversation continues in a new process.
      if (Date.now() > deadline) await session?.close();
      await sleep(50);
    }
  }

  // --- The loop ---

  private async run(): Promise<void> {
    const { signal } = this.halt;
    try {
      await this.join();
      void this.hub.listen(signal, {
        event: (event) => this.onRoomEvent(event),
        up: () => {
          this.hubIsBack();
          this.wake();
        },
        down: (reason) => {
          if (!this.turn) this.hubIsGone(reason);
        },
      });
      let recover = true;
      while (!signal.aborted) {
        if (this.limitedUntil > 0) await this.waitForLimit();
        if (!this.session) await this.openSession();
        if (!this.session) continue;
        this.awake = false;
        const interruptsBefore = this.interrupts;
        const claim = await this.insist(() =>
          this.hub.request<InboxClaim>('POST', `${this.path}/inbox/claim`, { recover, fresh: this.fresh })
        );
        recover = false;
        if (claim.prompt !== null) {
          await this.runTurn(claim.items.map((item) => item.id), claim.prompt, this.interrupts !== interruptsBefore);
        } else if (claim.held === 'cooldown') {
          await this.readLimit();
        } else {
          this.update({ phase: 'idle', detail: '', error: null });
          await this.nextWake();
        }
      }
    } catch (err) {
      if (!signal.aborted) this.fail(err);
    } finally {
      this.halt.abort();
      await this.session?.close();
      this.session = null;
      this.settled();
    }
  }

  private fail(err: unknown): void {
    const code = err instanceof RunnerError ? err.code : 'crashed';
    const detail = errorText(err);
    this.log('error', detail);
    this.update({ phase: 'error', detail, error: { code, detail } });
  }

  private wake(): void {
    this.awake = true;
    this.wakeUp();
  }

  private nextWake(): Promise<void> {
    return this.awake ? Promise.resolve() : new Promise((resolve) => (this.wakeUp = resolve));
  }

  private onRoomEvent(event: RoomEvent): void {
    const { agentId } = this.spec;
    const about = (event.payload ?? {}) as { agentId?: string; emergencyStopped?: boolean };
    const stopped =
      event.type === 'room.emergency_stop' ||
      (event.type === 'room.updated' && about.emergencyStopped === true) ||
      (event.type === 'snapshot' && event.payload.room.emergencyStopped);
    if (stopped) void this.interrupt();
    if (event.type === 'agent.removed' && about.agentId === agentId) {
      this.log('warn', 'This agent was removed from the room.');
      void this.stop();
    }
    if (event.type === 'room.updated' || (event.type === 'inbox.updated' && about.agentId === agentId)) this.wake();
  }

  // --- The room ---

  private get path(): string {
    return `/agents/${encodeURIComponent(this.spec.agentId)}`;
  }

  /** Retries until it works or the agent is stopped, so an answer is not lost while the connection is down. */
  private async insist<T>(attempt: () => Promise<T>): Promise<T> {
    for (let delay = 500; ; delay = Math.min(delay * 2, 30_000)) {
      try {
        const result = await attempt();
        this.hubIsBack();
        return result;
      } catch (err) {
        this.halt.signal.throwIfAborted();
        this.hubIsGone(errorText(err));
        await sleep(delay, undefined, { signal: this.halt.signal });
      }
    }
  }

  private hubIsGone(detail: string): void {
    // A usage limit matters more to the user.
    if (this.state.error && this.state.error.code !== 'hub_unreachable') return;
    this.update({ phase: 'error', detail, error: { code: 'hub_unreachable', detail } });
  }

  private hubIsBack(): void {
    if (this.state.error?.code !== 'hub_unreachable') return;
    this.update({ phase: this.turn ? 'thinking' : this.session ? 'idle' : 'starting', detail: '', error: null });
  }

  private async join(): Promise<void> {
    const { agentId, name, runtime, owner, role, model, effort, agentToken, joinToken } = this.spec;
    const join = (token: string) =>
      this.hub.request<{ agentToken: string }>('POST', '/agents/join', { agentId, name, runtime, owner, role, model, effort }, token);
    const joined = await this.insist(async () => {
      if (!agentToken) return join(joinToken);
      return join(agentToken).catch((err: unknown) => {
        if (err instanceof HubError && (err.status === 401 || err.status === 403)) return join(joinToken);
        throw err;
      });
    });
    this.hub.token = joined.agentToken;
    this.update({ agentToken: joined.agentToken });
    this.log('info', 'Joined the room.');
  }

  private async finishItems(messageIds: number[], outcome: InboxDoneInput['outcome'], reply = ''): Promise<void> {
    const shortened = `${reply.slice(0, MAX_TEXT - 100)}\n\n[The rest was too long to post.]`;
    const body: InboxDoneInput = { messageIds, outcome, ...(reply ? { reply: reply.length > MAX_TEXT ? shortened : reply } : {}) };
    await this.report(`${this.path}/inbox/done`, body);
  }

  /** Tells the room something it has to know. An answer it refuses is logged, since repeating it cannot help. */
  private async report(subPath: string, body: object): Promise<void> {
    await this.insist(() =>
      this.hub.request('POST', subPath, body).catch((err: unknown) => {
        if (!(err instanceof HubError) || ![400, 403, 404, 413].includes(err.status)) throw err;
        this.log('error', `The room refused ${subPath}: ${err.message}`);
      })
    ).catch((err: unknown) => {
      if (!this.halt.signal.aborted) throw err;
    });
  }

  // --- The CLI ---

  /** Leaves `session` empty when the CLI could not start and should be tried again. */
  private async openSession(): Promise<void> {
    const { spec } = this;
    const { signal } = this.halt;
    if (this.crashes >= MAX_CRASHES) throw new RunnerError('crashed', this.lastCrash);
    if (this.crashes > 0) await sleep(500 * 2 ** (this.crashes - 1), undefined, { signal });
    this.update({ phase: 'starting', detail: '' });
    const { briefing } = await this.insist(() => this.hub.request<{ briefing: string }>('GET', `${this.path}/briefing`));
    try {
      const session = await (spec.runtime === 'claude-code' ? openClaude : openAntigravity)({
        spec,
        agentToken: this.hub.token,
        mcpUrl: this.hub.mcpUrl,
        briefing,
        // If the conversation itself is what breaks the CLI, the last try goes without it.
        resume: this.crashes < MAX_CRASHES - 1 ? this.state.sessionId : null,
        signal,
        onSessionId: (sessionId) => {
          if (sessionId !== this.state.sessionId) this.update({ sessionId });
        },
        onThinking: () => this.progress('thinking'),
        onText: (text) => {
          if (this.turn) this.turn.text = text;
          this.progress('writing');
        },
        onTool: (label) => this.progress('tool', label),
        onLog: (level, text) => this.log(level, text),
        decide: (request, askSignal) => this.decide(request, askSignal),
      });
      this.session = session;
      this.fresh = !session.resumed;
      // A continued conversation keeps the instructions it began with, so changed ones go with the next message.
      this.newBriefing = session.resumed && briefing !== this.givenBriefing ? briefing : '';
      this.givenBriefing = briefing;
      void session.exited.then((detail) => {
        if (this.session === session) this.session = null;
        if (!this.turn && !signal.aborted) this.noteCrash(detail);
        this.wake();
      });
      this.log('info', `${CLI_NAME[spec.runtime]} is ready.`);
    } catch (err) {
      signal.throwIfAborted();
      if (err instanceof RunnerError) throw err;
      this.noteCrash(errorText(err));
    }
  }

  private noteCrash(detail: string): void {
    this.crashes++;
    this.lastCrash = detail;
    this.log('error', `${CLI_NAME[this.spec.runtime]} stopped: ${detail}`);
  }

  // --- One turn ---

  private async runTurn(messageIds: number[], prompt: string, interrupted: boolean): Promise<void> {
    const { spec, session } = this;
    const id = randomUUID();
    const stream = new TurnStream(id, (body) => this.hub.request('POST', `${this.path}/stream`, body));
    const turn: Turn = { id, interrupted, text: '', openAsks: 0, locks: new Map(), stream };
    this.turn = turn;
    this.update({ phase: 'thinking', detail: '', error: null });
    void stream.push('thinking', '', '');
    const startedAt = Date.now();

    if (spec.access !== 'read' && !interrupted) {
      await spec.beforeTurn?.().catch((err: unknown) => this.log('warn', `Before the turn: ${errorText(err)}`));
    }
    const text = this.newBriefing ? `${this.newBriefing}\n\n${prompt}` : prompt;
    const result: TurnResult = turn.interrupted || !session ? { kind: 'interrupted' } : await session.prompt(text);

    for (const { close } of this.asks.values()) close(null);
    await this.releaseLocks(turn);
    await this.settle(messageIds, result, startedAt);
    const ended = stream.push('end', turn.text, '');
    if (this.halt.signal.aborted) await ended;
    this.turn = null;
    if (result.kind === 'login') throw new RunnerError('login_required', result.detail);
  }

  private async settle(messageIds: number[], result: TurnResult, startedAt: number): Promise<void> {
    if (this.halt.signal.aborted) return this.finishItems(messageIds, 'retry');
    switch (result.kind) {
      case 'done':
      case 'failed': {
        this.crashes = 0;
        this.fresh = false;
        this.newBriefing = '';
        const lastTurnMs = Date.now() - startedAt;
        this.update({ lastTurnMs, turns: this.state.turns + 1 });
        if (result.kind === 'done') {
          this.log('info', `Answered in ${(lastTurnMs / 1000).toFixed(1)} s.`);
          return this.finishItems(messageIds, 'done', result.reply);
        }
        // The CLI has already retried. Saying so is better than silence for whoever is waiting.
        this.log('error', result.detail);
        return this.finishItems(messageIds, 'done', `I could not finish this: ${result.detail}`);
      }
      case 'interrupted':
        this.log('info', 'The turn was stopped.');
        return this.finishItems(messageIds, 'cancelled');
      case 'limit':
        await this.startLimit(result);
        return this.finishItems(messageIds, 'retry');
      case 'crashed':
        this.noteCrash(result.detail);
        return this.finishItems(messageIds, 'retry');
      case 'login':
        return this.finishItems(messageIds, 'retry');
    }
  }

  private progress(phase: AgentPhase & AgentStreamInput['phase'], detail = ''): void {
    const { turn } = this;
    if (!turn) return;
    if (turn.openAsks > 0 && phase !== 'waiting') return;
    const changed = this.state.phase !== phase || this.state.detail !== detail;
    if (!changed && phase !== 'writing') return;
    if (changed) this.update({ phase, detail });
    void turn.stream.push(phase, turn.text, detail);
  }

  // --- Usage limit ---

  private async startLimit({ detail, resetsAt }: Limit): Promise<void> {
    this.limitedUntil = Math.max(resetsAt ?? Date.now() + UNKNOWN_LIMIT_MS, Date.now() + 1000);
    const minutes = Math.min(360, Math.ceil((this.limitedUntil - Date.now()) / 60_000));
    this.log('warn', detail);
    this.showLimit(detail);
    await this.report(`${this.path}/cooldown`, { minutes, reason: detail.slice(0, 300) });
  }

  /** The room remembers a limit from before this app was restarted. */
  private async readLimit(): Promise<void> {
    const { agents } = await this.insist(() => this.hub.request<{ agents: AgentCard[] }>('GET', ''));
    const until = Date.parse(agents.find((agent) => agent.agentId === this.spec.agentId)?.cooldownUntil ?? '');
    this.limitedUntil = Number.isNaN(until) ? Date.now() + 1000 : until;
    this.showLimit('The usage limit was reached.');
  }

  private showLimit(detail: string): void {
    const cooldownUntil = new Date(this.limitedUntil).toISOString();
    this.update({ phase: 'cooldown', detail, cooldownUntil, error: { code: 'rate_limit', detail } });
  }

  private async waitForLimit(): Promise<void> {
    const { signal } = this.halt;
    while (Date.now() < this.limitedUntil) {
      // Short steps, because timers stand still while the PC sleeps.
      await sleep(Math.min(this.limitedUntil - Date.now(), 60_000), undefined, { signal });
    }
    this.limitedUntil = 0;
    await this.report(`${this.path}/cooldown`, { minutes: 0 });
    this.update({ phase: 'idle', detail: '', cooldownUntil: null, error: null });
  }

  // --- Permissions and file locks ---

  private async decide(request: ToolRequest, signal: AbortSignal): Promise<Verdict> {
    const { turn, spec } = this;
    if (!turn || turn.interrupted) return { allow: false, reason: 'The turn was stopped.' };
    const { action, reason, files } = judge(request, spec.access, spec.projectDir);
    if (action === 'refuse') return { allow: false, reason };
    if (action === 'ask') {
      const same = JSON.stringify([request.kind, request.kind === 'other' ? request.input : request.title]);
      if (!this.always.has(same)) {
        const decision = await this.ask(turn, request, signal);
        if (decision === null) return { allow: false, reason: 'The turn was stopped.' };
        if (decision === 'deny') return { allow: false, reason: 'The user said no to this.', byUser: true };
        if (decision === 'always') this.always.add(same);
      }
    }
    for (const file of files) {
      const refusal = await this.lock(turn, file);
      if (refusal) return { allow: false, reason: refusal };
    }
    return { allow: true };
  }

  private ask(turn: Turn, request: ToolRequest, signal: AbortSignal): Promise<Decision | null> {
    const { key, roomCode, agentId } = this.state;
    const kind = request.kind === 'command' || request.kind === 'edit' ? request.kind : 'other';
    const ask: PermissionAsk = { id: randomUUID(), key, roomCode, agentId, kind, title: request.title, detail: describeInput(request.input) };
    return new Promise((resolve) => {
      const close = (decision: Decision | null) => {
        if (!this.asks.delete(ask.id)) return;
        turn.openAsks--;
        this.events.emit('permission-closed', { id: ask.id });
        this.progress(decision === 'allow' || decision === 'always' ? 'tool' : 'thinking', decision === 'deny' ? '' : request.label);
        resolve(decision);
      };
      this.asks.set(ask.id, { ask, close });
      turn.openAsks++;
      signal.addEventListener('abort', () => close(null), { once: true });
      this.progress('waiting', request.label);
      this.events.emit('permission', ask);
      if (signal.aborted) close(null);
    });
  }

  /** Reserves a file until the turn ends. Returns why not when a teammate has it. */
  private async lock(turn: Turn, file: string): Promise<string | null> {
    const { agentId } = this.spec;
    if ((turn.locks.get(file)?.renewAt ?? 0) > Date.now()) return null;
    try {
      const body = { action: 'acquire', agentId, pattern: file, ttlMinutes: LOCK_MINUTES, reason: 'editing' };
      const { lock } = await this.hub.request<{ lock: FileLock }>('POST', '/locks', body);
      turn.locks.set(file, { id: lock.id, renewAt: Date.now() + (LOCK_MINUTES / 2) * 60_000 });
      return null;
    } catch (err) {
      if (!(err instanceof HubError)) return `${file} could not be reserved because the room cannot be reached. Try again in a moment.`;
      if (err.status === 409) return this.describeHolder(file, err.message);
      // Some names, such as very long ones, cannot be reserved. That is no reason to block the work.
      this.log('warn', `${file} was not reserved: ${err.message}`);
      return null;
    }
  }

  private async describeHolder(file: string, conflict: string): Promise<string> {
    const holderId = /held by (\S+)/.exec(conflict)?.[1] ?? 'a teammate';
    const room = await this.hub.request<{ agents: AgentCard[] }>('GET', '').catch(() => null);
    const name = room?.agents.find((agent) => agent.agentId === holderId)?.name;
    const holder = name ? `${name} (${holderId})` : holderId;
    return `${file} is being edited by ${holder}. Do something else first, or ask them with mesh_send.`;
  }

  private async releaseLocks(turn: Turn): Promise<void> {
    const { agentId } = this.spec;
    await Promise.all([...turn.locks.values()].map(({ id }) => this.report('/locks', { action: 'release', agentId, lockId: id })));
  }

  // --- Reporting ---

  private emitState(): void {
    this.events.emit('state', { ...this.state });
  }

  private update(patch: Partial<AgentRunState>): void {
    Object.assign(this.state, patch);
    this.emitState();
    if (this.state.phase !== 'starting') this.settled();
  }

  private log(level: AgentLog['level'], text: string): void {
    if (text) this.events.emit('log', { key: this.state.key, level, text, at: new Date().toISOString() });
  }
}
