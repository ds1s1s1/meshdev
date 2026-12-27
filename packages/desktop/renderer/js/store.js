const PAGE = 100;

const byIdOf = (list, key) => new Map(list.map((x) => [x[key], x]));

/**
 * Everything the room screen shows. Views listen to one topic each and redraw only their part:
 * room, agents, message, messages, plan, tasks, locks, stream, asks, connection, tracking.
 */
export class RoomStore {
  #listeners = new Map();
  #finishedTurns = new Set();

  constructor(open) {
    this.open = open;
    this.room = null;
    this.agents = new Map();
    this.messages = [];
    this.tasks = new Map();
    this.plans = new Map();
    this.locks = [];
    /** What the runner on this PC says about its own agents. */
    this.runs = new Map();
    /** The answer each agent is writing now, by agent id. */
    this.streams = new Map();
    this.asks = new Map();
    this.locals = new Map(open.agents.map((a) => [a.agentId, a]));
    this.connection = 'connecting';
    /** Files waiting in the composer. Kept here because the screen is drawn again when the language changes. */
    this.attachments = [];
    this.tracking = 'on';
    this.hasOlder = true;
  }

  on(topics, cb, signal) {
    for (const topic of [topics].flat()) {
      const set = this.#listeners.get(topic) ?? new Set();
      this.#listeners.set(topic, set.add(cb));
      signal?.addEventListener('abort', () => set.delete(cb));
    }
  }

  emit(topic, payload) {
    for (const cb of this.#listeners.get(topic) ?? []) cb(payload);
  }

  get isHost() {
    return this.open.isHost;
  }

  get stopped() {
    return Boolean(this.room?.emergencyStopped);
  }

  get lead() {
    const all = [...this.agents.values()];
    return all.find((a) => a.isLead) ?? all[0] ?? null;
  }

  name(agentId) {
    return this.agents.get(agentId)?.name ?? agentId;
  }

  setConnection(state) {
    if (state === this.connection) return;
    this.connection = state;
    this.emit('connection');
  }

  setTracking(state) {
    if (state === this.tracking) return;
    this.tracking = state;
    this.emit('tracking');
  }

  setRun(run) {
    if (run.roomCode !== this.open.roomCode) return;
    this.runs.set(run.agentId, run);
    if (['stopped', 'error', 'cooldown'].includes(run.phase)) this.#dropStream(run.agentId);
    this.emit('agents');
  }

  setLocal(agent) {
    this.locals.set(agent.agentId, agent);
    this.emit('agents');
  }

  removeLocal(agentId) {
    this.locals.delete(agentId);
    this.runs.delete(agentId);
    this.emit('agents');
  }

  addAsk(ask) {
    if (ask.roomCode !== this.open.roomCode) return;
    this.asks.set(ask.id, ask);
    this.emit('asks');
    this.emit('agents');
  }

  closeAsk(id) {
    if (!this.asks.delete(id)) return;
    this.emit('asks');
    this.emit('agents');
  }

  addOlder(messages) {
    this.hasOlder = messages.length >= PAGE;
    const first = this.messages[0]?.id ?? Infinity;
    const older = messages.filter((m) => m.id < first);
    this.messages = [...older, ...this.messages];
    return older.length;
  }

  static PAGE = PAGE;

  apply(event) {
    const p = event.payload;
    switch (event.type) {
      case 'snapshot':
        return this.#applySnapshot(p);
      case 'room.updated':
        this.room = p;
        return this.emit('room');
      case 'agent.updated':
        this.agents.set(p.agentId, p);
        if (p.status === 'offline') this.#dropStream(p.agentId);
        return this.emit('agents');
      case 'agent.removed':
        this.agents.delete(p.agentId);
        this.#dropStream(p.agentId);
        return this.emit('agents');
      case 'agent.stream':
        return this.#applyStream(p);
      case 'message.created':
        return this.#addMessage(p);
      case 'task.created':
      case 'task.updated':
        this.tasks.set(p.id, p);
        return this.emit('tasks');
      case 'lock.updated':
        this.locks = p;
        return this.emit('locks');
      case 'plan.updated': {
        const before = this.plans.get(p.id);
        this.plans.set(p.id, p);
        return this.emit('plan', { plan: p, proposedNow: p.status === 'proposed' && before?.status !== 'proposed' });
      }
    }
  }

  #applySnapshot(p) {
    this.room = p.room;
    this.agents = byIdOf(p.agents, 'agentId');
    this.tasks = byIdOf(p.tasks, 'id');
    this.plans = byIdOf(p.plans, 'id');
    this.locks = p.locks;
    this.streams.clear();
    const known = this.messages.at(-1)?.id ?? 0;
    const fresh = p.messages.filter((m) => m.id > known);
    for (const topic of ['room', 'agents', 'tasks', 'locks', 'stream']) this.emit(topic);
    if (this.messages.length > 0 && fresh.length < p.messages.length) {
      for (const msg of fresh) this.#addMessage(msg);
      return;
    }
    // First load, or offline for so long that the newest page no longer touches what is on screen.
    this.messages = p.messages;
    this.hasOlder = p.messages.length >= PAGE;
    this.emit('messages');
  }

  #addMessage(msg) {
    if (msg.id <= (this.messages.at(-1)?.id ?? 0)) return;
    this.messages.push(msg);
    const live = msg.msgType === 'reply' && this.streams.has(msg.senderId);
    if (live) this.#dropStream(msg.senderId, false);
    this.emit('message', msg);
    if (live) this.emit('agents');
  }

  #applyStream(s) {
    if (this.#finishedTurns.has(`${s.agentId}:${s.turnId}`)) return;
    const now = this.streams.get(s.agentId);
    if (now?.turnId === s.turnId && s.seq <= now.seq) return;
    if (now && now.turnId !== s.turnId) this.#finishedTurns.add(`${s.agentId}:${now.turnId}`);
    if (s.phase === 'end') {
      // The final message normally lands first or right after. Without one the turn simply had nothing to say.
      this.streams.set(s.agentId, { ...now, ...s, text: s.text || now?.text || '' });
      setTimeout(() => {
        if (this.streams.get(s.agentId)?.turnId === s.turnId) this.#dropStream(s.agentId);
      }, 2500);
    } else {
      this.streams.set(s.agentId, s);
    }
    this.emit('stream', s.agentId);
    if (now?.phase !== s.phase || now?.detail !== s.detail) this.emit('agents');
  }

  #dropStream(agentId, tell = true) {
    const s = this.streams.get(agentId);
    if (!s) return;
    this.#finishedTurns.add(`${agentId}:${s.turnId}`);
    this.streams.delete(agentId);
    if (tell) this.emit('stream', agentId);
  }
}
