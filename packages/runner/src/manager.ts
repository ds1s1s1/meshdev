import { EventEmitter } from 'node:events';
import { Agent, type ManagerEvents } from './agent.js';
import type { AgentRunState, AgentSpec, PermissionAsk } from './types.js';

/** Runs the agents of this PC. Each has its own CLI process and works at the same time as the others. */
export class AgentManager extends EventEmitter<ManagerEvents> {
  private readonly agents = new Map<string, Agent>();

  /** Resolves when the agent is ready, or with `error` set. An agent that is already running starts over. */
  async start(spec: AgentSpec): Promise<AgentRunState> {
    const agent = new Agent(spec, this);
    const { key } = agent.state;
    const previous = this.agents.get(key);
    this.agents.set(key, agent);
    await previous?.stop();
    return agent.start();
  }

  async stop(key: string): Promise<void> {
    const agent = this.agents.get(key);
    await agent?.stop();
    if (this.agents.get(key) === agent) this.agents.delete(key);
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.agents.keys()].map((key) => this.stop(key)));
  }

  /** Stops the current turn. The agent stays on. */
  async interrupt(key: string): Promise<void> {
    await this.agents.get(key)?.interrupt();
  }

  list(): AgentRunState[] {
    return [...this.agents.values()].map((agent) => ({ ...agent.state }));
  }

  pendingPermissions(): PermissionAsk[] {
    return [...this.agents.values()].flatMap((agent) => [...agent.asks.values()].map(({ ask }) => ask));
  }

  /** False when the question is no longer open. */
  answerPermission(id: string, decision: 'allow' | 'always' | 'deny'): boolean {
    for (const agent of this.agents.values()) {
      const open = agent.asks.get(id);
      if (!open) continue;
      open.close(decision);
      return true;
    }
    return false;
  }
}
