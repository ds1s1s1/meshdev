import { setTimeout as sleep } from 'node:timers/promises';
import type { WsEvent } from '@meshdev/protocol';
import { WebSocket } from 'ws';

/** The hub pings every 30 seconds. Silence for longer than this means the connection is dead. */
const SILENCE_MS = 75_000;

export class HubError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

export type RoomEvent = WsEvent | { type: 'snapshot'; payload: { room: { emergencyStopped: boolean } } };

/** One agent's connection to its room. */
export class Hub {
  token = '';
  private readonly origin: string;

  constructor(
    hubUrl: string,
    private readonly roomCode: string
  ) {
    this.origin = hubUrl.replace(/(?<!\/)\/+$/, '');
  }

  get mcpUrl(): string {
    return `${this.origin}/mcp`;
  }

  async request<T>(method: 'GET' | 'POST', subPath: string, body?: object, token = this.token): Promise<T> {
    const res = await fetch(`${this.origin}/api/rooms/${encodeURIComponent(this.roomCode)}${subPath}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const text = await res.text();
    if (!res.ok) {
      let message = `The room answered with error ${res.status}.`;
      try {
        message = String((JSON.parse(text) as { error?: unknown }).error ?? message);
      } catch {
        // A proxy in between may answer with a web page.
      }
      throw new HubError(message, res.status);
    }
    return JSON.parse(text) as T;
  }

  /** Stays connected until `signal` is aborted. */
  async listen(
    signal: AbortSignal,
    on: { event: (event: RoomEvent) => void; up: () => void; down: (reason: string) => void }
  ): Promise<void> {
    let delay = 500;
    while (!signal.aborted) {
      try {
        await this.connect(signal, on.event, () => {
          delay = 500;
          on.up();
        });
      } catch (err) {
        if (!signal.aborted) on.down(errorText(err));
      }
      await sleep(delay, undefined, { signal }).catch(() => {});
      delay = Math.min(delay * 2, 30_000);
    }
  }

  private async connect(signal: AbortSignal, onEvent: (event: RoomEvent) => void, onOpen: () => void): Promise<void> {
    const { ticket } = await this.request<{ ticket: string }>('POST', '/ws-ticket', {});
    signal.throwIfAborted();
    const query = new URLSearchParams({ room: this.roomCode, ticket });
    const ws = new WebSocket(`${this.origin.replace(/^http/, 'ws')}/ws?${query}`, { handshakeTimeout: 10_000 });
    const end = () => ws.terminate();
    signal.addEventListener('abort', end, { once: true });
    const silence = setTimeout(end, SILENCE_MS);
    try {
      await new Promise<void>((resolve, reject) => {
        ws.on('open', onOpen);
        ws.on('ping', () => silence.refresh());
        ws.on('message', (data) => {
          silence.refresh();
          try {
            onEvent(JSON.parse(String(data)) as RoomEvent);
          } catch (err) {
            reject(err);
          }
        });
        ws.on('error', reject);
        ws.on('close', () => resolve());
      });
    } finally {
      clearTimeout(silence);
      signal.removeEventListener('abort', end);
      ws.terminate();
    }
  }
}

export function errorText(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  // fetch hides the useful part ("connect ECONNREFUSED ...") in the cause.
  return err.cause instanceof Error && err.cause.message ? err.cause.message : err.message;
}
