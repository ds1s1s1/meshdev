import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { shownPath, type ToolRequest } from './policy.js';
import { CliProcess, RunnerError } from './process.js';
import { SERVER, TurnText, type Session, type SessionOptions, type TurnResult } from './session.js';

interface ContentBlock {
  type: string;
  name?: string;
  input?: Record<string, unknown>;
}

/** The parts of Claude Code's stream-json output that are used here. */
interface ClaudeMessage {
  type: string;
  subtype?: string;
  session_id?: string;
  parent_tool_use_id?: string | null;
  request_id?: string;
  request?: { subtype: string; tool_name?: string; input?: Record<string, unknown> };
  response?: { subtype: string; request_id: string; response?: { account?: { tokenSource?: string } } };
  event?: { type: string; content_block?: { type: string }; delta?: { type: string; text?: string } };
  message?: { content?: ContentBlock[] | string };
  error?: string;
  rate_limit_info?: { status?: string; resetsAt?: number };
  is_error?: boolean;
  result?: string;
  errors?: string[];
}

const HARMLESS = new Set([
  'Read', 'Glob', 'Grep', 'LS', 'NotebookRead', 'ToolSearch', 'WebSearch', 'Skill', 'Task', 'Agent',
  'TodoRead', 'TodoWrite', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate', 'TaskOutput', 'TaskStop',
  'BashOutput', 'KillShell', 'ListMcpResourcesTool', 'ReadMcpResourceTool',
]);
const EDITS = ['Edit', 'MultiEdit', 'Write', 'NotebookEdit'];
const COMMANDS = ['Bash', 'PowerShell'];

/** These wait for a person at a terminal, leave the project folder, or start work outside a turn. */
const UNFIT = [
  'AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode', 'EnterWorktree', 'ExitWorktree',
  'CronCreate', 'ScheduleWakeup', 'Monitor', 'Workflow', 'SendMessage', 'PushNotification',
];

const LOGIN_ERRORS = new Set(['authentication_failed', 'oauth_org_not_allowed']);

function toolRequest(name: string, input: Record<string, unknown>, projectDir: string): ToolRequest {
  const text = (...keys: string[]) => String(keys.map((key) => input[key]).find((value) => typeof value === 'string') ?? '');
  if (name.startsWith(`mcp__${SERVER}__`)) {
    const action = name.slice(`mcp__${SERVER}__`.length);
    return { kind: 'room', title: action, label: action, paths: [], input };
  }
  const file = text('file_path', 'notebook_path', 'path');
  if (EDITS.includes(name)) {
    return { kind: 'edit', title: file, label: `Edit ${shownPath(projectDir, file)}`, paths: file ? [file] : [], input };
  }
  if (COMMANDS.includes(name)) {
    const command = text('command');
    return { kind: 'command', title: command, label: command, paths: [], input };
  }
  const subject = file ? shownPath(projectDir, file) : text('pattern', 'query', 'url', 'description', 'skill');
  const label = `${name} ${subject}`.trim();
  return { kind: HARMLESS.has(name) ? 'read' : 'other', title: label, label, paths: [], input };
}

/** The file holds the agent's token, so it lives only as long as the process that reads it. */
async function writeMcpConfig({ spec, agentToken, mcpUrl }: SessionOptions): Promise<string> {
  await fs.mkdir(spec.stateDir, { recursive: true });
  for (const name of await fs.readdir(spec.stateDir)) {
    // Left behind when the app was killed.
    if (/^mcp-.*\.json$/.test(name)) await fs.rm(path.join(spec.stateDir, name), { force: true });
  }
  const file = path.join(spec.stateDir, `mcp-${randomUUID()}.json`);
  const headers = { Authorization: `Bearer ${agentToken}`, 'x-meshdev-room': spec.roomCode };
  await fs.writeFile(file, JSON.stringify({ mcpServers: { [SERVER]: { type: 'http', url: mcpUrl, headers } } }), { mode: 0o600 });
  return file;
}

export async function openClaude(options: SessionOptions): Promise<Session> {
  const { spec, resume } = options;
  const configFile = await writeMcpConfig(options);
  const settings = {
    // "ask" wins over allow rules in the project, so every edit passes through the runner and its file locks.
    permissions: { defaultMode: 'default', ask: EDITS },
  };
  const blocked = spec.access === 'read' ? [...UNFIT, ...EDITS, ...COMMANDS] : UNFIT;
  const args = [
    '-p',
    ...['--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'],
    ...['--permission-prompt-tool', 'stdio', '--mcp-config', configFile, '--strict-mcp-config'],
    ...['--allowedTools', `mcp__${SERVER}`, '--disallowedTools', blocked.join(',')],
    ...['--setting-sources', 'project,local', '--settings', JSON.stringify(settings)],
    ...['--append-system-prompt', options.briefing],
    ...(spec.model ? ['--model', spec.model] : []),
    ...(spec.effort ? ['--effort', spec.effort] : []),
    ...(resume ? ['--resume', resume] : []),
  ];

  let turn: (TurnText & { finish: (result: TurnResult) => void; error?: string }) | null = null;
  let strayTurn = false;
  let limit: ClaudeMessage['rate_limit_info'];
  const asks = new Map<string, AbortController>();
  let ready: (account: { tokenSource?: string } | undefined) => void;
  const started = new Promise<{ tokenSource?: string } | undefined>((resolve) => (ready = resolve));

  const answerRequest = async (id: string, request: NonNullable<ClaudeMessage['request']>) => {
    if (request.subtype !== 'can_use_tool') {
      cli.send({ type: 'control_response', response: { subtype: 'error', request_id: id, error: 'Not supported here.' } });
      return;
    }
    const input = request.input ?? {};
    const ask = new AbortController();
    asks.set(id, ask);
    const verdict = await options.decide(toolRequest(request.tool_name ?? '', input, spec.projectDir), ask.signal);
    asks.delete(id);
    const response = verdict.allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: verdict.reason };
    cli.send({ type: 'control_response', response: { subtype: 'success', request_id: id, response } });
  };

  const endTurn = (message: ClaudeMessage) => {
    const stray = strayTurn;
    strayTurn = false;
    if (stray || !turn) return;
    const { finish, interrupted, error = '' } = turn;
    if (interrupted) return finish({ kind: 'interrupted' });
    if (!message.is_error) return finish({ kind: 'done', reply: message.result?.trim() || turn.answer });
    const detail = message.result || message.errors?.join('\n') || error || 'Claude Code could not finish.';
    if (LOGIN_ERRORS.has(error)) return finish({ kind: 'login', detail });
    const resetsAt = limit?.status === 'rejected' && limit.resetsAt ? limit.resetsAt * 1000 : 0;
    const overLimit = resetsAt > Date.now();
    if (overLimit || error === 'rate_limit') return finish({ kind: 'limit', detail, resetsAt: overLimit ? resetsAt : null });
    finish({ kind: 'failed', detail });
  };

  const onMessage = (raw: unknown) => {
    const message = raw as ClaudeMessage;
    if (message.type === 'control_response') {
      if (message.response?.request_id === 'start') ready(message.response.response?.account);
      return;
    }
    if (message.type === 'control_request' && message.request && message.request_id) {
      void answerRequest(message.request_id, message.request);
      return;
    }
    if (message.type === 'control_cancel_request') asks.get(message.request_id ?? '')?.abort();
    if (message.type === 'rate_limit_event') limit = message.rate_limit_info;
    if (message.type === 'result') endTurn(message);
    if (message.type === 'system' && message.subtype === 'init') {
      if (message.session_id) options.onSessionId(message.session_id);
      // The CLI can start a turn by itself. Its result must not be taken for the answer to the next prompt.
      strayTurn = !turn;
    }
    // Messages of a subagent carry the id of the call that started it.
    if (!turn || strayTurn || message.parent_tool_use_id) return;
    if (message.type === 'stream_event') {
      const { content_block: block, delta } = message.event ?? {};
      if (block?.type === 'text') turn.startPart();
      if (block?.type === 'thinking') options.onThinking();
      if (delta?.type === 'text_delta' && delta.text) {
        turn.add(delta.text);
        options.onText(turn.text);
      }
    } else if (message.type === 'assistant') {
      if (message.error) turn.error = message.error;
      const content = Array.isArray(message.message?.content) ? message.message.content : [];
      for (const { type, name = '', input = {} } of content) {
        if (type === 'tool_use') options.onTool(toolRequest(name, input, spec.projectDir).label);
      }
    } else if (message.type === 'user') {
      options.onThinking();
    }
  };

  let cli: CliProcess;
  try {
    cli = new CliProcess({
      spec,
      args,
      // Loading the room tools up front saves a round trip before the first call.
      // Without background tasks a finished turn means finished work.
      env: { ENABLE_TOOL_SEARCH: 'false', CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' },
      signal: options.signal,
      onMessage,
      onLog: (text) => options.onLog('warn', text),
    });
  } catch (err) {
    await fs.rm(configFile, { force: true });
    throw err;
  }
  const cleaned = cli.exited.then(() => {
    for (const ask of asks.values()) ask.abort();
    return fs.rm(configFile, { force: true });
  });

  cli.send({ type: 'control_request', request_id: 'start', request: { subtype: 'initialize' } });
  const account = await Promise.race([started, cli.exited]);
  if (typeof account === 'string') {
    if (resume && /No conversation found/i.test(account)) {
      options.onLog('warn', 'Claude Code no longer has the earlier conversation. Starting a new one.');
      return openClaude({ ...options, resume: null });
    }
    throw new Error(account);
  }
  if (account?.tokenSource === 'none') {
    await cli.kill();
    throw new RunnerError('login_required', 'Claude Code is not signed in.');
  }
  cli.markReady();

  return {
    resumed: resume !== null,
    exited: cli.exited,
    prompt(text) {
      return new Promise((resolve) => {
        const finish = (result: TurnResult) => {
          turn = null;
          resolve(result);
        };
        const current = Object.assign(new TurnText(), { finish });
        turn = current;
        void cli.exited.then((detail) => finish(current.interrupted ? { kind: 'interrupted' } : { kind: 'crashed', detail }));
        cli.send({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
      });
    },
    interrupt() {
      if (!turn) return;
      turn.interrupted = true;
      for (const ask of asks.values()) ask.abort();
      cli.send({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } });
    },
    async close() {
      await cli.kill();
      await cleaned;
    },
  };
}
