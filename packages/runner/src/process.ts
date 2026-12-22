import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentRunState, AgentSpec } from './types.js';

type ErrorCode = NonNullable<AgentRunState['error']>['code'];

/** An error the user has to do something about, so starting again by itself would not help. */
export class RunnerError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string
  ) {
    super(message);
  }
}

/** npm installs CLIs as .cmd files, which Windows only runs through a shell. This finds the program inside. */
function resolveCommand(binary: string): { file: string; args: string[] } {
  if (!fs.statSync(binary, { throwIfNoEntry: false })?.isFile()) {
    throw new RunnerError('not_installed', `${binary} was not found.`);
  }
  if (!/\.(cmd|bat|ps1)$/i.test(binary)) return { file: binary, args: [] };
  const dir = path.dirname(binary);
  const programs = [...fs.readFileSync(binary, 'utf8').matchAll(/"%(?:~dp0|dp0%)\\([^"%]+\.(?:exe|[cm]?js))"/gi)];
  const target = programs.length > 0 ? path.join(dir, programs[programs.length - 1][1]) : '';
  if (!target || !fs.existsSync(target)) {
    throw new RunnerError('not_installed', `${binary} is a script and the program behind it was not found. Choose the .exe file.`);
  }
  if (/\.exe$/i.test(target)) return { file: target, args: [] };
  const node = path.join(dir, 'node.exe');
  return { file: fs.existsSync(node) ? node : 'node', args: [target] };
}

function childEnv(spec: AgentSpec, extra: Record<string, string>): NodeJS.ProcessEnv {
  // An API key would silently replace the user's subscription. MESHDEV_* belongs to the hub.
  const drop = /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|GEMINI_API_KEY|GOOGLE_API_KEY|MESHDEV_.*)$/i;
  // Started from inside a Claude Code session, these would tie the new process to that one.
  const parentSession = process.env.CLAUDECODE ? /^(CLAUDECODE|CLAUDE_CODE_(?!GIT_BASH_PATH$).*)$/i : null;
  const kept = Object.entries(process.env).filter(
    ([name, value]) => !drop.test(name) && !parentSession?.test(name) && !value?.includes(spec.joinToken)
  );
  return { ...Object.fromEntries(kept), ...extra };
}

interface CliOptions {
  spec: AgentSpec;
  args: string[];
  env: Record<string, string>;
  /** Aborting it kills the process. */
  signal: AbortSignal;
  onMessage(message: unknown): void;
  onLog(text: string): void;
}

/** A CLI that speaks one JSON object per line on stdin and stdout. */
export class CliProcess {
  /** Resolves when the process is gone, with the last thing it wrote to stderr. */
  readonly exited: Promise<string>;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly startTimer: NodeJS.Timeout;
  private alive = true;
  private killing: Promise<void> | null = null;

  constructor({ spec, args, env, signal, onMessage, onLog }: CliOptions) {
    signal.throwIfAborted();
    if (!fs.statSync(spec.projectDir, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`The project folder ${spec.projectDir} does not exist.`);
    }
    const command = resolveCommand(spec.binary);
    this.child = spawn(command.file, [...command.args, ...(spec.binaryArgs ?? []), ...args], {
      cwd: spec.projectDir,
      env: childEnv(spec, env),
      windowsHide: true,
      detached: process.platform !== 'win32',
    });

    let rest = '';
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk: string) => {
      // Not readline: it also splits on U+2028, which JSON allows inside strings.
      const lines = (rest + chunk).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          onMessage(JSON.parse(line));
        } catch (err) {
          onLog(`Unexpected output (${err instanceof Error ? err.message : String(err)}): ${line.slice(0, 200)}`);
        }
      }
    });

    let lastError = '';
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk: string) => {
      lastError = (lastError + chunk).slice(-2000);
      onLog(chunk.trim());
    });
    // Writing to a process that just died is reported by `exited`.
    this.child.stdin.on('error', () => {});

    const stop = () => void this.kill();
    signal.addEventListener('abort', stop, { once: true });
    this.startTimer = setTimeout(() => {
      lastError = 'The program did not get ready within a minute.';
      stop();
    }, 60_000);

    this.exited = new Promise((resolve) => {
      const finish = (text: string) => {
        this.alive = false;
        clearTimeout(this.startTimer);
        signal.removeEventListener('abort', stop);
        resolve(text.trim());
      };
      this.child.once('error', (err) => finish(err.message));
      this.child.once('exit', (code) => {
        this.alive = false;
        // 'close' waits for the last output, but never comes while a grandchild still holds the pipe.
        const done = () => finish(lastError || `The program closed unexpectedly (exit code ${code}).`);
        const timer = setTimeout(done, 500);
        this.child.once('close', () => {
          clearTimeout(timer);
          done();
        });
      });
    });
  }

  send(message: object): void {
    if (this.alive) this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  /** Call once the CLI has answered, or it is taken for stuck and stopped. */
  markReady(): void {
    clearTimeout(this.startTimer);
  }

  /** Ends the process and everything it started. */
  kill(): Promise<void> {
    this.killing ??= this.killTree();
    return this.killing;
  }

  private async killTree(): Promise<void> {
    const { pid } = this.child;
    if (!this.alive || pid === undefined) return;
    if (process.platform === 'win32') {
      const taskkill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
      await new Promise<void>((resolve) => {
        spawn(taskkill, ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
          .once('error', () => resolve())
          .once('exit', () => resolve());
      });
      this.child.kill();
    } else {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        this.child.kill('SIGKILL');
      }
    }
    await this.exited;
  }
}
