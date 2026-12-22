// What both fake CLIs do when a message contains a line like "DO say hello". Shared, so the tests can treat them the same.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const [logFile, ...flags] = process.argv.slice(2).filter((arg, i) => i === 0 || arg.startsWith('--fake-'));

export const hasFlag = (name) => flags.includes(`--fake-${name}`);

export function record(event, data = {}) {
  fs.appendFileSync(logFile, `${JSON.stringify({ event, pid: process.pid, at: Date.now(), ...data })}\n`);
}

/** Writes one JSON line in four pieces, each cut in the middle of a character. */
export async function writeInPieces(message) {
  const bytes = Buffer.from(`${JSON.stringify(message)}\n`);
  const insideCharacter = [...bytes.keys()].filter((i) => (bytes[i] & 0xc0) === 0x80);
  let from = 0;
  for (const part of [0.2, 0.5, 0.8]) {
    const to = insideCharacter[Math.floor(insideCharacter.length * part)];
    process.stdout.write(bytes.subarray(from, to));
    from = to;
    await sleep(40);
  }
  process.stdout.write(bytes.subarray(from));
}

function firstTime(what) {
  const before = fs.readFileSync(logFile, 'utf8').includes(`"event":"${what}"`);
  record(what);
  return !before;
}

/**
 * `cli` offers say(text), sayInPieces(text), tool(name, value) -> refusal or null, limit(resetsAt), signedOut() and fail(text).
 * Returns when the turn is over. `turn.stopped` turns true when the runner interrupts.
 */
export async function act(prompt, cli, turn) {
  const [, verb = 'say', value = 'ok'] = /^DO (\S+) ?(.*)$/m.exec(prompt) ?? [];
  record('prompt', { prompt, session: cli.session() });
  switch (verb) {
    case 'say':
      for (const word of value.split(/(?<= )/)) {
        await cli.say(word);
        await sleep(20);
      }
      return;
    case 'pieces':
      // U+2028 is a line break to some readers, but not to JSON.
      return cli.sayInPieces(`${value}\u2028.`);
    case 'who':
      return cli.say(`pid ${process.pid} session ${cli.session()}`);
    case 'count':
      for (let i = 1; !turn.stopped; i++) {
        await cli.say(`${i} `);
        await sleep(20);
      }
      return;
    case 'hang':
      return new Promise(() => {});
    case 'edit':
    case 'command':
    case 'fetch':
    case 'read': {
      const refusals = [];
      for (const item of value.split(' + ')) refusals.push(await cli.tool(verb, item));
      return cli.say(refusals.map((refusal) => refusal ?? 'allowed').join(' | '));
    }
    case 'spawn': {
      // Detached, because Windows ends the ordinary children of a Node process together with it.
      const code = 'setInterval(() => {}, 1000)';
      const child = spawn(process.execPath, ['-e', code], { stdio: 'ignore', detached: process.platform === 'win32', windowsHide: true });
      return cli.say(`child ${child.pid}`);
    }
    case 'crash':
      record('crash');
      process.stderr.write('boom\n');
      return process.exit(3);
    case 'crash-once':
      if (firstTime('crash-once')) {
        process.stderr.write('boom\n');
        return process.exit(3);
      }
      return cli.say('back again');
    case 'limit-once':
      return firstTime('limit') ? cli.limit(Math.ceil(Date.now() / 1000) + 2) : cli.say('limit is over');
    case 'signed-out':
      return cli.signedOut();
    case 'fail':
      return cli.fail(value);
    default:
      throw new Error(`Unknown verb ${verb}`);
  }
}
