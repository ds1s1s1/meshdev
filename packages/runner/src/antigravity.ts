import fs from 'node:fs/promises';
import path from 'node:path';
import { shownPath, type ToolRequest } from './policy.js';
import { CliProcess, RunnerError } from './process.js';
import { SERVER, TurnText, type Session, type SessionOptions, type TurnResult } from './session.js';

interface ToolCall {
  name?: string;
  kind?: string;
  title?: string;
  args?: Record<string, unknown>;
  rawInput?: Record<string, unknown>;
  locations?: { path?: string }[];
  content?: { type?: string; path?: string }[];
}

/** The parts of the Agent Client Protocol that are used here. */
interface RpcMessage {
  id?: number | string;
  method?: string;
  params?: {
    update?: Omit<ToolCall, 'content'> & { sessionUpdate?: string; content?: unknown };
    toolCall?: ToolCall;
    options?: { optionId: string; kind: string }[];
  };
  result?: unknown;
  error?: { code?: number; message?: string };
}

interface SessionReply {
  sessionId?: string;
  models?: { availableModels?: { modelId: string }[] };
  modes?: { currentModeId?: string };
}

class RpcError extends Error {
  constructor(
    message: string,
    readonly code?: number
  ) {
    super(message);
  }
}

// The words the CLI itself uses to recognize its quota errors.
const QUOTA = /RESOURCE_EXHAUSTED|quota|\b429\b|exhausted your capacity|rate.?limit|usage limit/i;
const NEEDS_LOGIN = /authentication required|auth_required|unauthenticated|not (?:signed|logged) in/i;
const READING = new Set(['read', 'search', 'think']);
const EDITING = new Set(['edit', 'delete', 'move']);

function isLoginError(err: unknown): boolean {
  return err instanceof RpcError && (err.code === -32000 || NEEDS_LOGIN.test(err.message));
}

/** "Resets in 2h30m5s" as a time, when the message says so. */
function resetTime(message: string): number | null {
  const found = /resets? in\s+(?:(\d+)d)?\s*(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+)s)?/i.exec(message);
  const [days, hours, minutes, seconds] = (found ?? []).slice(1).map((part) => Number(part ?? 0));
  const total = (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
  return total > 0 ? Date.now() + total : null;
}

function toolRequest(call: ToolCall, projectDir: string): ToolRequest {
  const { name = '', kind = 'other' } = call;
  const input = call.args ?? call.rawInput ?? {};
  const title = call.title || name || 'Unknown action';

  // MCP tools are called directly as mcp_<server>_<tool>, or through call_mcp_tool.
  const server = name === 'call_mcp_tool' ? input.ServerName : undefined;
  const roomTool = server === SERVER ? String(input.ToolName) : new RegExp(`^mcp_${SERVER}_(mesh_\\w+)$`).exec(name)?.[1];
  if (roomTool) return { kind: 'room', title: roomTool, label: roomTool, paths: [], input };
  if (String(server ?? name.replace(/^mcp_/, '')).startsWith(SERVER)) {
    return { kind: 'old-bridge', title, label: title, paths: [], input };
  }

  const diffs = Array.isArray(call.content) ? call.content : [];
  const paths = [...(call.locations ?? []), ...diffs]
    .map((place) => place.path)
    .filter((file) => file !== undefined)
    // Finished calls name Windows files as "/C:/dir/file".
    .map((file) => file.replace(/^\/([A-Za-z]:)/, '$1'));
  const files = [...new Set(paths.map((file) => path.normalize(file)))];
  if (EDITING.has(kind)) {
    const file = files[0] ?? title;
    return { kind: 'edit', title: files.join(', ') || title, label: `Edit ${shownPath(projectDir, file)}`, paths: files, input };
  }
  if (name === 'run_command' && typeof input.CommandLine === 'string') {
    return { kind: 'command', title: input.CommandLine, label: input.CommandLine, paths: [], input };
  }
  const label = files.length > 0 ? `${kind === 'read' ? 'Read' : name} ${shownPath(projectDir, files[0])}` : title;
  return { kind: READING.has(kind) || name === 'search_web' ? 'read' : 'other', title: label, label, paths: files, input };
}

/**
 * Antigravity edits files without asking when the user's own settings allow it, and then nothing would reserve them.
 * A hook makes it ask every time. Hooks are only read from workspace folders, so it gets a small one of its own.
 */
async function writeHooks(stateDir: string): Promise<string> {
  const folder = path.join(stateDir, 'antigravity-hooks');
  const answer = '{"decision":"force_ask"}';
  const command = process.platform === 'win32' ? `echo ${answer}` : `echo '${answer}'`;
  const matcher = 'write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content|sed_file|notebook_edit|run_command';
  const hooks = { [SERVER]: { PreToolUse: [{ matcher, hooks: [{ type: 'command', command }] }] } };
  await fs.mkdir(path.join(folder, '.agents'), { recursive: true });
  await fs.writeFile(path.join(folder, '.agents', 'hooks.json'), JSON.stringify(hooks));
  return fs.realpath(folder);
}

export async function openAntigravity(options: SessionOptions): Promise<Session> {
  const { spec } = options;
  const hooksFolder = await writeHooks(spec.stateDir);
  const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (err: Error) => void }>();
  let lastId = 0;
  let sessionId = '';
  let turn: (TurnText & { ask: AbortController; explained: Promise<unknown>[] }) | null = null;

  const call = <T>(method: string, params: object): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const id = ++lastId;
      waiting.set(id, { resolve: (value) => resolve(value as T), reject });
      cli.send({ jsonrpc: '2.0', id, method, params });
      // Also covers a process that was already gone.
      void cli.exited.then((detail) => reject(new Error(detail)));
    });
  const promptOnce = (text: string) =>
    call<{ stopReason?: string }>('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });

  const answerPermission = async (params: NonNullable<RpcMessage['params']>): Promise<object> => {
    const asking = turn;
    if (!asking || asking.interrupted) return { outcome: { outcome: 'cancelled' } };
    const verdict = await options.decide(toolRequest(params.toolCall ?? {}, spec.projectDir), asking.ask.signal);
    // Never the "always" options: those would change the user's own Antigravity settings.
    const option = params.options?.find((o) => o.kind === (verdict.allow ? 'allow_once' : 'reject_once'));
    if (asking.interrupted || !option) return { outcome: { outcome: 'cancelled' } };
    if (!verdict.allow && !verdict.byUser) {
      // The protocol has no field for a reason, but a prompt sent during a turn continues that turn.
      const explained = promptOnce(`[MeshDev] ${verdict.reason}`);
      explained.catch(() => {});
      asking.explained.push(explained);
    }
    return { outcome: { outcome: 'selected', optionId: option.optionId } };
  };

  const onMessage = (raw: unknown) => {
    const message = raw as RpcMessage;
    if (message.method === undefined) {
      const request = waiting.get(Number(message.id));
      waiting.delete(Number(message.id));
      if (message.error) request?.reject(new RpcError(message.error.message ?? 'Unknown error', message.error.code));
      else request?.resolve(message.result);
      return;
    }
    if (message.id !== undefined) {
      const { id, method, params = {} } = message;
      if (method === 'session/request_permission') {
        void answerPermission(params).then((result) => cli.send({ jsonrpc: '2.0', id, result }));
      } else {
        cli.send({ jsonrpc: '2.0', id, error: { code: -32601, message: `${method} is not supported.` } });
      }
      return;
    }
    const update = message.params?.update;
    if (!turn || !update) return;
    if (update.sessionUpdate === 'agent_message_chunk') {
      const { text } = (update.content ?? {}) as { text?: string };
      if (!text) return;
      turn.add(text);
      options.onText(turn.text);
    } else if (update.sessionUpdate === 'agent_thought_chunk') {
      options.onThinking();
    } else if (update.sessionUpdate === 'tool_call') {
      turn.startPart();
      options.onTool(toolRequest({ ...update, content: undefined }, spec.projectDir).label);
    }
  };

  const cli = new CliProcess({
    spec,
    args: ['acp'],
    env: {},
    signal: options.signal,
    onMessage,
    onLog: (text) => options.onLog('warn', text),
  });

  const open = async (): Promise<boolean> => {
    await call('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
      clientInfo: { name: 'meshdev', version: '0.2.0' },
    });
    const headers = [
      { name: 'Authorization', value: `Bearer ${options.agentToken}` },
      { name: 'x-meshdev-room', value: spec.roomCode },
    ];
    const params = {
      cwd: await fs.realpath(spec.projectDir),
      additionalDirectories: [hooksFolder],
      mcpServers: [{ type: 'http', name: SERVER, url: options.mcpUrl, headers }],
      // eagerMcpServers puts the room tools in the prompt, so the agent does not have to look them up first.
      _meta: { antigravity: { systemPrompt: { append: options.briefing }, eagerMcpServers: [SERVER] } },
    };
    let reply: SessionReply | null = null;
    if (options.resume) {
      reply = await call<SessionReply>('session/resume', { ...params, sessionId: options.resume }).catch((err: unknown) => {
        if (!(err instanceof RpcError) || isLoginError(err)) throw err;
        options.onLog('warn', `Could not continue the earlier conversation (${err.message}). Starting a new one.`);
        return null;
      });
    }
    const resumed = reply !== null;
    reply ??= await call<SessionReply>('session/new', params);
    sessionId = reply.sessionId ?? options.resume ?? '';
    options.onSessionId(sessionId);
    await configure(reply);
    return resumed;
  };

  /** Settings the CLI refuses leave it on its defaults. */
  const configure = async ({ models, modes }: SessionReply) => {
    const set = (method: string, params: object) =>
      call(method, { sessionId, ...params }).catch((err: unknown) => {
        if (!(err instanceof RpcError)) throw err;
        options.onLog('warn', `Antigravity did not accept ${JSON.stringify(params)}: ${err.message}`);
      });
    // In the other modes files are edited without asking.
    if (modes?.currentModeId && modes.currentModeId !== 'default') await set('session/set_mode', { modeId: 'default' });
    if (spec.model) {
      // `agy models` lists names that include the effort, the session options keep them apart.
      const full = models?.availableModels?.some(({ modelId }) => modelId === spec.model);
      if (full) await set('session/set_model', { modelId: spec.model });
      else await set('session/set_config_option', { configId: 'model', value: spec.model });
    }
    if (spec.effort) await set('session/set_config_option', { configId: 'thought_level', value: spec.effort });
  };

  let resumed: boolean;
  try {
    resumed = await open();
  } catch (err) {
    await cli.kill();
    if (isLoginError(err)) throw new RunnerError('login_required', 'Antigravity is not signed in.');
    throw err;
  }
  cli.markReady();

  const runTurn = async (current: NonNullable<typeof turn>, text: string): Promise<TurnResult> => {
    try {
      let { stopReason } = await promptOnce(text);
      while (current.explained.length > 0) {
        if (current.interrupted) cancel();
        ({ stopReason } = (await current.explained.shift()) as { stopReason?: string });
      }
      if (current.interrupted) return { kind: 'interrupted' };
      if (stopReason === 'end_turn' || (stopReason !== 'cancelled' && current.answer)) return { kind: 'done', reply: current.answer };
      return { kind: 'failed', detail: `Antigravity stopped early (${stopReason}).` };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      if (current.interrupted) return { kind: 'interrupted' };
      if (!(err instanceof RpcError)) return { kind: 'crashed', detail };
      if (isLoginError(err)) return { kind: 'login', detail };
      if (QUOTA.test(detail)) return { kind: 'limit', detail, resetsAt: resetTime(detail) };
      return { kind: 'failed', detail };
    }
  };
  const cancel = () => cli.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });

  return {
    resumed,
    exited: cli.exited,
    async prompt(text) {
      const current = Object.assign(new TurnText(), { ask: new AbortController(), explained: [] });
      turn = current;
      const result = await runTurn(current, text);
      turn = null;
      // Closes a question that is still open when the turn is over.
      current.ask.abort();
      return result;
    },
    interrupt() {
      if (!turn) return;
      turn.interrupted = true;
      turn.ask.abort();
      cancel();
    },
    close: () => cli.kill(),
  };
}
