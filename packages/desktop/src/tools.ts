import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { InstallableTool, Runtime, Tools, ToolStatus } from './api.js';

export type ToolName = keyof Tools;

export interface Command {
  file: string;
  /** Goes before the real arguments, e.g. the script when `file` is node. */
  args: string[];
}

export interface Places {
  home: string;
  localAppData: string;
  appData: string;
  programFiles: string[];
  path: string[];
}

export const CLI_OF: Record<Runtime, 'claude' | 'agy'> = { 'claude-code': 'claude', antigravity: 'agy' };

const isWindows = process.platform === 'win32';

function thisPc(): Places {
  const home = os.homedir();
  return {
    home,
    localAppData: process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'),
    appData: process.env.APPDATA || path.join(home, 'AppData', 'Roaming'),
    programFiles: [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter((p): p is string => Boolean(p)),
    path: (process.env.PATH ?? '').split(path.delimiter).filter((p) => path.isAbsolute(p)),
  };
}

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

export function compareVersions(a: string, b: string): number {
  const [x, y] = [a, b].map((name) => (name.match(/\d+/g) ?? []).map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (x[i] ?? -1) - (y[i] ?? -1);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Folders in `base` whose name starts with `prefix`, highest version first. */
function versionDirs(base: string, prefix = ''): string[] {
  try {
    return fs
      .readdirSync(base, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.startsWith(prefix))
      .map((d) => d.name)
      .sort((a, b) => compareVersions(b, a))
      .map((name) => path.join(base, name));
  } catch {
    return [];
  }
}

const PACKAGES: Record<InstallableTool, string> = {
  claude: 'Anthropic.ClaudeCode',
  agy: 'Google.AntigravityCLI',
  git: 'Git.Git',
  cloudflared: 'Cloudflare.cloudflared',
};

/** A program installed a moment ago is not in the PATH this app started with. */
function fromWinget(tool: InstallableTool, at: Places): string[] {
  const winget = path.join(at.localAppData, 'Microsoft', 'WinGet');
  return [path.join(winget, 'Links'), ...versionDirs(path.join(winget, 'Packages'), PACKAGES[tool])].map((dir) => path.join(dir, `${tool}.exe`));
}

/** Where each tool may be, best first. Installed CLIs come before the copy inside the VS Code extension. */
function candidates(tool: ToolName, at: Places): string[] {
  const inPath = at.path.flatMap((dir) =>
    isWindows ? [path.join(dir, `${tool}.exe`), path.join(dir, `${tool}.cmd`)] : [path.join(dir, tool)]
  );
  const inProgramFiles = (...rel: string[]) => at.programFiles.map((dir) => path.join(dir, ...rel));
  switch (tool) {
    case 'claude':
      return [
        path.join(at.home, '.local', 'bin', 'claude.exe'),
        path.join(at.home, '.claude', 'local', 'claude.exe'),
        ...inPath,
        ...fromWinget('claude', at),
        path.join(at.appData, 'npm', 'claude.cmd'),
        ...versionDirs(path.join(at.home, '.vscode', 'extensions'), 'anthropic.claude-code-').map((dir) =>
          path.join(dir, 'resources', 'native-binary', 'claude.exe')
        ),
        ...versionDirs(path.join(at.localAppData, 'Claude-3p', 'claude-code'))
          .flatMap((dir) => versionDirs(dir))
          .map((dir) => path.join(dir, 'claude.exe')),
      ];
    case 'agy':
      return [
        path.join(at.home, '.gemini', 'bin', 'agy.exe'),
        path.join(at.localAppData, 'agy', 'bin', 'agy.exe'),
        path.join(at.home, '.local', 'bin', 'agy.exe'),
        ...inPath,
        ...fromWinget('agy', at),
      ];
    case 'git':
      return [
        ...inPath,
        ...inProgramFiles('Git', 'cmd', 'git.exe'),
        path.join(at.localAppData, 'Programs', 'Git', 'cmd', 'git.exe'),
      ];
    case 'node':
      return [...inPath, ...inProgramFiles('nodejs', 'node.exe')];
    case 'cloudflared':
      return [
        ...inPath,
        ...inProgramFiles('cloudflared', 'cloudflared.exe'),
        path.join(at.localAppData, 'cloudflared', 'cloudflared.exe'),
      ];
    case 'tailscale':
      return [...inPath, ...inProgramFiles('Tailscale', 'tailscale.exe')];
  }
}

/** npm installs a .cmd file. Running its target directly keeps cmd.exe and its quoting rules out. */
function resolveShim(shim: string, at: Places): Command | null {
  let text: string;
  try {
    text = fs.readFileSync(shim, 'utf8');
  } catch {
    return null;
  }
  for (const match of text.matchAll(/%(?:~dp0|dp0%)\\([^"\r\n]+?\.(?:js|mjs|cjs|exe))"/gi)) {
    const target = path.join(path.dirname(shim), match[1]);
    if (path.basename(target).toLowerCase() === 'node.exe' || !isFile(target)) continue;
    if (/\.exe$/i.test(target)) return { file: target, args: [] };
    const node = search('node', at);
    return node && { file: node.file, args: [target] };
  }
  return null;
}

export function search(tool: ToolName, at: Places): Command | null {
  for (const file of candidates(tool, at)) {
    if (!isFile(file)) continue;
    const command = /\.cmd$/i.test(file) ? resolveShim(file, at) : { file, args: [] };
    if (command) return command;
  }
  return null;
}

const found = new Map<ToolName, Command>();

/** Finds a tool without starting any process. The answer is kept until the file goes away. */
export function findTool(tool: ToolName): Command | null {
  const known = found.get(tool);
  if (known && isFile(known.file)) return known;
  const command = search(tool, thisPc());
  if (command) found.set(tool, command);
  else found.delete(tool);
  return command;
}

/**
 * Windows reads a whole program inside the call that starts it. For agy.exe (330 MB) that froze the app for
 * four seconds, so cmd.exe starts it and does the waiting.
 */
export function startThroughCmd(command: Command): Command {
  // These mean something to cmd.exe even inside a path.
  if (!isWindows || [command.file, ...command.args].some((part) => /[&^%<>|"]/.test(part))) return command;
  return { file: process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe', args: ['/d', '/c', 'call', command.file, ...command.args] };
}

function output(tool: Command, args: string[]): Promise<string> {
  const command = startThroughCmd(tool);
  return new Promise((resolve) => {
    execFile(
      command.file,
      [...command.args, ...args],
      {
        // The first start after an update can take several seconds while Windows scans the file.
        timeout: 10_000,
        windowsHide: true,
        // Agents run without the key, so it must not count as being signed in.
        env: { ...process.env, ANTHROPIC_API_KEY: undefined },
      },
      (_err, stdout, stderr) => resolve(stdout || stderr)
    );
  });
}

async function claudeSignedIn(claude: Command): Promise<boolean | undefined> {
  try {
    const status = JSON.parse(await output(claude, ['auth', 'status'])) as { loggedIn?: unknown };
    return typeof status.loggedIn === 'boolean' ? status.loggedIn : undefined;
  } catch {
    return undefined;
  }
}

async function check(tool: ToolName): Promise<ToolStatus> {
  const command = findTool(tool);
  if (!command) return { installed: false, version: '', path: '' };
  const [text, signedIn] = await Promise.all([
    output(command, [tool === 'tailscale' ? 'version' : '--version']),
    tool === 'claude' ? claudeSignedIn(command) : undefined,
  ]);
  return {
    installed: true,
    version: /\d+(?:\.\d+)+/.exec(text)?.[0] ?? '',
    path: command.args[0] ?? command.file,
    ...(signedIn === undefined ? {} : { signedIn }),
  };
}

let tools: Promise<Tools> | null = null;

export function getTools(refresh = false): Promise<Tools> {
  if (refresh || !tools) {
    found.clear();
    tools = Promise.all(
      (['claude', 'agy', 'git', 'node', 'tailscale', 'cloudflared'] as const).map(async (t) => [t, await check(t)] as const)
    ).then((entries) => Object.fromEntries(entries) as Tools);
  }
  return tools;
}

/** Opens the CLI's own sign-in in a console window. `onClosed` runs when that window is gone. */
export function openSignIn(runtime: Runtime, command: Command, onClosed: () => void): void {
  const args = runtime === 'claude-code' ? 'auth login' : 'login';
  // The paths travel as variables, so nothing in them is read as part of the command line.
  const target = command.args[0] ? '"%MESHDEV_CLI%" "%MESHDEV_CLI_SCRIPT%"' : '"%MESHDEV_CLI%"';
  const child = spawn('cmd.exe', ['/d', '/c', `start "MeshDev" /wait ${target} ${args}`], {
    cwd: os.homedir(),
    env: { ...process.env, MESHDEV_CLI: command.file, MESHDEV_CLI_SCRIPT: command.args[0] ?? '' },
    windowsVerbatimArguments: true,
    windowsHide: true,
    stdio: 'ignore',
  });
  child.on('error', onClosed);
  child.on('exit', onClosed);
}

/** Installs a program with winget in a console window the user can read. False when winget is not on this PC. */
export function openInstaller(tool: InstallableTool, onClosed: () => void): boolean {
  const apps = path.join(thisPc().localAppData, 'Microsoft', 'WindowsApps');
  // An app alias cannot be opened as a file, only listed.
  if (!isWindows || !fs.existsSync(apps) || !fs.readdirSync(apps).includes('winget.exe')) return false;
  // The window stays open after an error, or nobody could read it.
  const install = `winget install --id ${PACKAGES[tool]} --exact --source winget || pause`;
  const child = spawn('cmd.exe', ['/d', '/c', `start "MeshDev" /wait cmd.exe /d /c "${install}"`], {
    cwd: os.homedir(),
    windowsVerbatimArguments: true,
    windowsHide: true,
    stdio: 'ignore',
  });
  child.on('error', onClosed);
  child.on('exit', onClosed);
  return true;
}
