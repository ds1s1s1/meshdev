export class HubError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/** Talks to one room on the hub: plain requests, plus a socket that comes back by itself. */
export class HubClient {
  #closed = false;
  #socket = null;
  #retry = 0;
  #timer = 0;

  constructor({ hubUrl, token, roomCode }) {
    this.base = hubUrl.replace(/\/+$/, '');
    this.token = token;
    this.roomCode = roomCode;
  }

  async request(method, path, body) {
    let res;
    try {
      res = await fetch(`${this.base}/api/rooms/${encodeURIComponent(this.roomCode)}${path}`, {
        method,
        headers: { Authorization: `Bearer ${this.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new HubError('unreachable', 0);
    }
    const isJson = res.headers.get('content-type')?.includes('json');
    const data = isJson ? await res.json().catch(() => ({})) : await res.text();
    if (!res.ok) throw new HubError(data?.error || res.statusText, res.status);
    return data;
  }

  get = (path) => this.request('GET', path);
  post = (path, body = {}) => this.request('POST', path, body);

  /** `onEvent` gets every hub event, starting with a full snapshot. `onState` gets 'live', 'lost', or 'refused' when the invite was cancelled or the room is gone. */
  connect(onEvent, onState) {
    this.onEvent = onEvent;
    this.onState = onState;
    void this.#open();
    window.addEventListener('online', this.reconnectNow);
  }

  reconnectNow = () => {
    if (this.#closed || this.#socket?.readyState === WebSocket.OPEN) return;
    this.#retry = 0;
    clearTimeout(this.#timer);
    void this.#open();
  };

  async #open() {
    try {
      const { ticket } = await this.post('/ws-ticket');
      if (this.#closed) return;
      const url = `${this.base.replace(/^http/, 'ws')}/ws?room=${encodeURIComponent(this.roomCode)}&ticket=${ticket}`;
      const socket = new WebSocket(url);
      this.#socket?.close();
      this.#socket = socket;
      socket.onopen = () => {
        this.#retry = 0;
        this.onState('live');
      };
      socket.onmessage = (e) => this.onEvent(JSON.parse(e.data));
      socket.onclose = () => {
        if (socket === this.#socket) this.#again();
      };
    } catch (err) {
      if (err.status !== 401) return this.#again();
      // The room said no, so asking again would only repeat the answer.
      if (!this.#closed) this.onState('refused');
    }
  }

  #again() {
    if (this.#closed) return;
    this.onState('lost');
    const wait = Math.min(15_000, 500 * 2 ** this.#retry++);
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#open(), wait * (0.8 + Math.random() * 0.4));
  }

  close() {
    this.#closed = true;
    clearTimeout(this.#timer);
    window.removeEventListener('online', this.reconnectNow);
    this.#socket?.close();
  }
}
