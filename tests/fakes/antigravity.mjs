// Speaks the Agent Client Protocol the way "agy acp" 1.6.2 does.
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { act, hasFlag, record, writeInPieces } from './brain.mjs';

record('start', { argv: process.argv.slice(2), env: process.env, cwd: process.cwd() });

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const update = (sessionUpdate, data) => ({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate, ...data } } });
const answers = new Map();
let sessionId = '';
let turn = null;

const TOOLS = {
  edit: (value) => ({ name: 'edit_file', kind: 'edit', args: { Path: value }, locations: [{ path: value }] }),
  command: (value) => ({ name: 'run_command', kind: 'execute', args: { CommandLine: value } }),
  fetch: (value) => ({ name: 'read_url_content', kind: 'fetch', args: { Url: value } }),
  read: (value) => ({ name: 'read_file', kind: 'read', args: { Path: value }, locations: [{ path: value }] }),
};

async function runTurn(id, prompt) {
  turn = { id, stopped: false, explain: null };
  let error = null;
  const chunk = (text) => update('agent_message_chunk', { content: { type: 'text', text } });
  await act(prompt, {
    session: () => sessionId,
    say: (text) => send(chunk(text)),
    sayInPieces: (text) => writeInPieces(chunk(text)),
    async tool(verb, value) {
      const call = { toolCallId: randomUUID(), title: value, ...TOOLS[verb](value) };
      send(update('tool_call', { ...call, status: 'in_progress' }));
      const requestId = randomUUID();
      const options = ['allow_once', 'allow_always', 'reject_once'].map((kind) => ({ optionId: kind, kind }));
      const explained = new Promise((resolve) => (turn.explain = resolve));
      send({ id: requestId, method: 'session/request_permission', params: { sessionId, toolCall: call, options } });
      const { outcome } = await new Promise((resolve) => answers.set(requestId, resolve));
      record('outcome', { outcome });
      if (outcome.optionId === 'allow_once') return null;
      // The user's own "no" comes without an explanation.
      return Promise.race([explained, new Promise((resolve) => setTimeout(resolve, 150, 'denied without a reason'))]);
    },
    limit: () => (error = { code: -32603, message: 'RESOURCE_EXHAUSTED: Individual quota reached. Resets in 2s.' }),
    signedOut: () => (error = { code: -32000, message: 'Authentication required' }),
    fail: (message) => (error = { code: -32603, message }),
  }, turn);
  const reply = error ? { error } : { result: { stopReason: turn.stopped ? 'cancelled' : 'end_turn' } };
  send({ id: turn.id, ...reply });
  turn = null;
}

function handle({ id, method, params, result }) {
  if (!method) return answers.get(id)?.(result);
  switch (method) {
    case 'initialize':
      return send({ id, result: { protocolVersion: 1 } });
    case 'session/new':
    case 'session/resume':
      record(method, { params });
      if (hasFlag('signed-out')) return send({ id, error: { code: -32000, message: 'Authentication required' } });
      if (params.sessionId?.startsWith('gone')) return send({ id, error: { code: -32603, message: 'Failed to read session' } });
      sessionId = params.sessionId ?? randomUUID();
      return send({ id, result: { sessionId, modes: { currentModeId: 'accept-edits' }, models: { availableModels: [] } } });
    case 'session/set_mode':
    case 'session/set_model':
    case 'session/set_config_option':
      record(method, { params });
      return send(params.value === 'unknown-model' ? { id, error: { code: -32602, message: 'Unknown model' } } : { id, result: {} });
    case 'session/cancel':
      record('interrupt');
      if (turn) turn.stopped = true;
      return undefined;
    case 'session/prompt': {
      const text = params.prompt[0].text;
      if (!turn) return void runTurn(id, text);
      // A prompt during a turn takes it over: the first one is answered at once and the work goes on.
      send({ id: turn.id, result: { stopReason: 'end_turn' } });
      turn.id = id;
      return turn.explain?.(text);
    }
    default:
      return send({ id, error: { code: -32601, message: method } });
  }
}

createInterface({ input: process.stdin })
  .on('line', (line) => handle(JSON.parse(line)))
  .on('close', () => process.exit(0));
