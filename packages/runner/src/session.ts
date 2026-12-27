import type { AgentLog, AgentSpec } from './types.js';
import type { ToolRequest, Verdict } from './policy.js';

/** Name of the room's MCP server inside both CLIs. */
export const SERVER = 'meshdev';

export type TurnResult =
  | { kind: 'done'; reply: string }
  | { kind: 'interrupted' }
  /** The CLI is fine but could not finish this turn, e.g. the service is down. */
  | { kind: 'failed'; detail: string }
  | { kind: 'limit'; detail: string; resetsAt: number | null }
  | { kind: 'login'; detail: string }
  | { kind: 'crashed'; detail: string };

export interface SessionOptions {
  spec: AgentSpec;
  agentToken: string;
  mcpUrl: string;
  briefing: string;
  /** Conversation to continue. */
  resume: string | null;
  /** Aborted when the agent is stopped. */
  signal: AbortSignal;
  onSessionId(id: string): void;
  onThinking(): void;
  /** `text` is everything written in this turn so far. */
  onText(text: string): void;
  onTool(label: string): void;
  onLog(level: AgentLog['level'], text: string): void;
  decide(request: ToolRequest, signal: AbortSignal): Promise<Verdict>;
}

/** One open CLI conversation. Only one prompt runs at a time. */
export interface Session {
  /** False when the CLI started a new conversation. */
  readonly resumed: boolean;
  readonly exited: Promise<string>;
  prompt(text: string): Promise<TurnResult>;
  interrupt(): void;
  close(): Promise<void>;
}

/** Collects what one turn writes. The answer is the part after the last tool call. */
export class TurnText {
  text = '';
  interrupted = false;
  private answerStart = 0;
  private newPart = false;

  add(chunk: string): void {
    if (this.newPart && this.text) {
      this.text += '\n\n';
      this.answerStart = this.text.length;
    }
    this.newPart = false;
    this.text += chunk;
  }

  startPart(): void {
    this.newPart = true;
  }

  get answer(): string {
    return this.text.slice(this.answerStart).trim() || this.text.trim();
  }
}
