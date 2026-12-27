// Speaks the stream-json protocol of Claude Code, as recorded from version 2.1.354.
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { act, hasFlag, record, writeInPieces } from './brain.mjs';

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
record('start', { argv: args, env: process.env, cwd: process.cwd() });

const resume = option('--resume');
if (resume?.startsWith('gone')) {
  process.stderr.write(`No conversation found with session ID: ${resume}\n`);
  process.exit(1);
}
const sessionId = resume ?? randomUUID();
const answers = new Map();
let turn = null;

const emit = (message) => process.stdout.write(`${JSON.stringify({ ...message, session_id: sessionId })}\n`);
const stream = (event) => emit({ type: 'stream_event', event, parent_tool_use_id: null });
const TOOLS = { edit: ['Edit', 'file_path'], command: ['Bash', 'command'], fetch: ['WebFetch', 'url'], read: ['Read', 'file_path'] };

async function runTurn(prompt) {
  turn = { stopped: false };
  let text = '';
  let ending = { subtype: 'success', is_error: false };
  const startText = () => stream({ type: 'content_block_start', content_block: { type: 'text', text: '' } });
  const failure = (error, result) => {
    emit({ type: 'assistant', message: { content: [{ type: 'text', text: result }] }, parent_tool_use_id: null, error });
    ending = { subtype: 'success', is_error: true, result };
  };
  emit({ type: 'system', subtype: 'init', tools: [], mcp_servers: [{ name: 'meshdev', status: 'connected' }] });
  // Output of a subagent, which is not part of the answer.
  emit({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'NOISE' } }, parent_tool_use_id: 'sub' });
  await act(prompt, {
    session: () => sessionId,
    say(part) {
      if (!text) startText();
      text += part;
      stream({ type: 'content_block_delta', delta: { type: 'text_delta', text: part } });
    },
    async sayInPieces(part) {
      startText();
      text += part;
      await writeInPieces({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: part } } });
    },
    async tool(verb, value) {
      const [name, field] = TOOLS[verb];
      const input = { [field]: value };
      emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name, input }] }, parent_tool_use_id: null });
      const id = randomUUID();
      emit({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: name, input } });
      const answer = await new Promise((resolve) => answers.set(id, resolve));
      emit({ type: 'user', message: { content: [{ type: 'tool_result' }] }, parent_tool_use_id: null });
      return answer.behavior === 'allow' ? null : answer.message;
    },
    limit(resetsAt) {
      emit({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt, rateLimitType: 'five_hour' } });
      failure('rate_limit', "You've hit your session limit");
    },
    signedOut: () => failure('authentication_failed', 'Not logged in · Please run /login'),
    fail: (message) => failure('server_error', message),
  }, turn);
  if (turn.stopped) ending = { subtype: 'error_during_execution', is_error: true };
  turn = null;
  emit({ type: 'result', result: text, ...ending });
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.type === 'control_request' && message.request.subtype === 'initialize') {
    const account = hasFlag('signed-out') ? { tokenSource: 'none' } : { subscriptionType: 'Claude Max' };
    emit({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: { account } } });
  } else if (message.type === 'control_request' && message.request.subtype === 'interrupt') {
    record('interrupt');
    if (turn) turn.stopped = true;
  } else if (message.type === 'control_response') {
    answers.get(message.response.request_id)?.(message.response.response);
  } else if (message.type === 'user') {
    void runTurn(message.message.content[0].text);
  }
}).on('close', () => process.exit(0));
