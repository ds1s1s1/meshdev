import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ToolStatus {
  installed: boolean;
  version: string;
}

export interface SystemInfo {
  platform: string;
  lanIps: string[];
  tailscaleIps: string[];
  tools: {
    claude: ToolStatus;
    agy: ToolStatus;
    git: ToolStatus;
    node: ToolStatus;
    cloudflared: ToolStatus;
    tailscale: ToolStatus;
  };
}

export interface SetupActionResult {
  file: string;
  label: string;
  status: 'created' | 'updated' | 'skipped';
  note?: string;
}

function isTailscaleIp(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return false;
  return parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

function safeExecFile(
  file: string,
  args: string[],
  timeoutMs: number,
  cwd?: string
): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    try {
      execFile(file, args, { timeout: timeoutMs, windowsHide: true, cwd }, (err, stdout, stderr) => {
        if (err) {
          resolve({ ok: false, output: '' });
          return;
        }
        resolve({ ok: true, output: String(stdout || stderr || '') });
      });
    } catch {
      resolve({ ok: false, output: '' });
    }
  });
}

function firstLine(output: string): string {
  return (output.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() || 'installed').slice(0, 80);
}

function latestSubdirFile(baseDir: string, dirPrefix: string, relSuffix: string[]): string | null {
  try {
    if (!fs.existsSync(baseDir)) return null;
    const dirs = fs
      .readdirSync(baseDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && (!dirPrefix || d.name.startsWith(dirPrefix)))
      .map((d) => d.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const d of dirs) {
      const candidate = path.join(baseDir, d, ...relSuffix);
      if (fs.existsSync(candidate)) return candidate;
    }
  } catch {
    // ignore unreadable dirs
  }
  return null;
}

/**
 * Finds common Windows install locations for agy, claude, and cloudflared when they are not on PATH.
 */
export function findKnownWindowsBinary(binName: string): string | null {
  if (process.platform !== 'win32') return null;
  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const lower = binName.toLowerCase();

  if (lower === 'agy') {
    const direct = [
      path.join(home, '.gemini', 'bin', 'agy.exe'),
      path.join(localAppData, 'agy', 'bin', 'agy.exe'),
      path.join(home, '.local', 'bin', 'agy.exe'),
    ];
    return direct.find((p) => fs.existsSync(p)) || null;
  }

  if (lower === 'claude') {
    const direct = [
      path.join(home, '.local', 'bin', 'claude.exe'),
      path.join(home, '.claude', 'local', 'claude.exe'),
      path.join(appData, 'npm', 'claude.cmd'),
    ];
    const hit = direct.find((p) => fs.existsSync(p));
    if (hit) return hit;

    const vsCodeBin = latestSubdirFile(path.join(home, '.vscode', 'extensions'), 'anthropic.claude-code-', [
      'resources',
      'native-binary',
      'claude.exe',
    ]);
    if (vsCodeBin) return vsCodeBin;

    const claude3pRoot = path.join(localAppData, 'Claude-3p', 'claude-code');
    if (fs.existsSync(claude3pRoot)) {
      try {
        const versions = fs
          .readdirSync(claude3pRoot, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name)
          .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
        for (const ver of versions) {
          const nested = latestSubdirFile(path.join(claude3pRoot, ver), '', ['claude.exe']);
          if (nested) return nested;
        }
      } catch {
        // ignore unreadable dirs
      }
    }
    return null;
  }

  if (lower === 'cloudflared') {
    const direct = [
      'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
      'C:\\Program Files\\cloudflared\\cloudflared.exe',
      path.join(localAppData, 'cloudflared', 'cloudflared.exe'),
    ];
    return direct.find((p) => fs.existsSync(p)) || null;
  }

  return null;
}

async function checkTool(cmd: string, args: string[] = ['--version']): Promise<ToolStatus> {
  const direct = await safeExecFile(cmd, args, 3000);
  if (direct.ok) {
    return { installed: true, version: firstLine(direct.output) };
  }

  if (process.platform === 'win32') {
    const known = findKnownWindowsBinary(cmd);
    if (known) {
      const res = /\.(cmd|bat)$/i.test(known)
        ? await safeExecFile('cmd.exe', ['/d', '/c', known, ...args], 3000)
        : await safeExecFile(known, args, 3000);
      return { installed: true, version: res.ok ? firstLine(res.output) : 'installed' };
    }
    const found = await safeExecFile('where.exe', [cmd], 2500, process.env.SystemRoot || undefined);
    if (!found.ok) {
      return { installed: false, version: '' };
    }
    const candidates = found.output
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (candidates.length === 0) {
      return { installed: false, version: '' };
    }

    const exePath = candidates.find((p) => /\.exe$/i.test(p));
    if (exePath) {
      const res = await safeExecFile(exePath, args, 3000);
      return { installed: true, version: res.ok ? firstLine(res.output) : 'installed' };
    }

    const shimPath = candidates.find((p) => /\.(cmd|bat)$/i.test(p));
    if (shimPath) {
      // Run .cmd/.bat via cmd.exe to avoid Node 22+ synchronous spawn EINVAL (CVE-2024-27980).
      const res = await safeExecFile('cmd.exe', ['/d', '/c', shimPath, ...args], 3000);
      return { installed: true, version: res.ok ? firstLine(res.output) : 'installed' };
    }

    return { installed: true, version: 'installed' };
  }

  return { installed: false, version: '' };
}

export async function detectSystemInfo(): Promise<SystemInfo> {
  const ifaces = os.networkInterfaces();
  const lanIps: string[] = [];
  const tailscaleIps: string[] = [];

  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (isTailscaleIp(info.address) || /tailscale/i.test(name)) {
        if (!tailscaleIps.includes(info.address)) tailscaleIps.push(info.address);
      } else if (!/vethernet|wsl|hyper-v|docker|virtualbox|vmware/i.test(name)) {
        if (!lanIps.includes(info.address)) lanIps.push(info.address);
      }
    }
  }

  const [claude, agy, git, node, cloudflared, tailscale] = await Promise.all([
    checkTool('claude', ['--version']),
    checkTool('agy', ['--version']),
    checkTool('git', ['--version']),
    checkTool('node', ['--version']),
    checkTool('cloudflared', ['--version']),
    checkTool('tailscale', ['version']),
  ]);

  return {
    platform: process.platform,
    lanIps,
    tailscaleIps,
    tools: { claude, agy, git, node, cloudflared, tailscale },
  };
}

function readJsonObject(filePath: string): Record<string, unknown> {
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export interface SetupClaudeOptions {
  projectDir: string;
  hubUrl: string;
  roomCode: string;
  token: string;
  agentToken?: string;
  agentId: string;
  owner: string;
  bridgesDir: string;
  hasNode: boolean;
}

export function setupClaudeProject(opts: SetupClaudeOptions): SetupActionResult[] {
  const resolvedDir = path.resolve(opts.projectDir);
  if (!fs.existsSync(resolvedDir) || !fs.statSync(resolvedDir).isDirectory()) {
    throw new Error(`Project directory does not exist: ${resolvedDir}`);
  }

  const hubUrl = opts.hubUrl.trim().replace(/\/+$/, '');
  const roomCode = opts.roomCode.trim().toUpperCase();
  const token = opts.token.trim();
  const agentToken = opts.agentToken?.trim() || '';
  const results: SetupActionResult[] = [];

  // 1. Merge <projectDir>/.mcp.json (preserving any existing servers)
  const mcpPath = path.join(resolvedDir, '.mcp.json');
  const existedMcp = fs.existsSync(mcpPath);
  const mcpJson = readJsonObject(mcpPath);
  const servers =
    mcpJson.mcpServers && typeof mcpJson.mcpServers === 'object' && !Array.isArray(mcpJson.mcpServers)
      ? { ...(mcpJson.mcpServers as Record<string, unknown>) }
      : {};

  // Always add Streamable HTTP endpoint (works zero-dependency!)
  servers.meshdev = {
    type: 'http',
    url: `${hubUrl}/mcp`,
    headers: {
      Authorization: `Bearer ${agentToken || token}`,
      'x-meshdev-room': roomCode,
    },
  };

  // Add Channels stdio bridge when Node.js is available on this machine
  const channelScript = path.join(opts.bridgesDir, 'claude-channel.mjs').replace(/\\/g, '/');
  if (opts.hasNode && fs.existsSync(channelScript)) {
    servers['meshdev-channel'] = {
      type: 'stdio',
      command: 'node',
      args: [channelScript],
      env: {
        MESHDEV_HUB_URL: hubUrl,
        MESHDEV_ROOM: roomCode,
        MESHDEV_TOKEN: token,
        ...(agentToken ? { MESHDEV_AGENT_TOKEN: agentToken } : {}),
        MESHDEV_AGENT_ID: opts.agentId,
        MESHDEV_AGENT_NAME: 'Claude Code',
        MESHDEV_OWNER: opts.owner,
      },
    };
  }

  mcpJson.mcpServers = servers;
  fs.writeFileSync(mcpPath, JSON.stringify(mcpJson, null, 2), 'utf8');
  results.push({
    file: '.mcp.json',
    label: 'إعداد اتصال Claude Code بالـ Hub',
    status: existedMcp ? 'updated' : 'created',
    note: opts.hasNode ? 'HTTP + Channels Push' : 'HTTP MCP (بدون Node)',
  });

  // 2. Install collaboration skill inside <projectDir>/.claude/skills/meshdev-collab/SKILL.md
  const skillSource = path.join(opts.bridgesDir, 'claude-skill.md');
  const skillDir = path.join(resolvedDir, '.claude', 'skills', 'meshdev-collab');
  const skillDest = path.join(skillDir, 'SKILL.md');
  if (fs.existsSync(skillSource)) {
    const existed = fs.existsSync(skillDest);
    fs.mkdirSync(skillDir, { recursive: true });
    fs.copyFileSync(skillSource, skillDest);
    results.push({
      file: '.claude/skills/meshdev-collab/SKILL.md',
      label: 'مهارة التعاون وتوزيع المهام',
      status: existed ? 'updated' : 'created',
    });
  }

  // 3. Configure PreToolUse lock hook in <projectDir>/.claude/settings.local.json (when Node is present)
  const hookScript = path.join(opts.bridgesDir, 'claude-lock-hook.mjs').replace(/\\/g, '/');
  if (opts.hasNode && fs.existsSync(hookScript)) {
    const settingsDir = path.join(resolvedDir, '.claude');
    const settingsPath = path.join(settingsDir, 'settings.local.json');
    const existed = fs.existsSync(settingsPath);
    fs.mkdirSync(settingsDir, { recursive: true });
    const settings = readJsonObject(settingsPath);
    const env =
      settings.env && typeof settings.env === 'object' && !Array.isArray(settings.env)
        ? { ...(settings.env as Record<string, unknown>) }
        : {};
    env.MESHDEV_HUB_URL = hubUrl;
    env.MESHDEV_ROOM = roomCode;
    env.MESHDEV_TOKEN = token;
    env.MESHDEV_AGENT_ID = opts.agentId;
    env.MESHDEV_REPO_ROOT = resolvedDir;
    settings.env = env;

    const hooks =
      settings.hooks && typeof settings.hooks === 'object' && !Array.isArray(settings.hooks)
        ? { ...(settings.hooks as Record<string, unknown>) }
        : {};
    const preTool = Array.isArray(hooks.PreToolUse) ? [...hooks.PreToolUse] : [];
    const marker = 'claude-lock-hook.mjs';
    const alreadyHas = preTool.some((entry) => JSON.stringify(entry).includes(marker));
    if (!alreadyHas) {
      preTool.push({
        matcher: 'Edit|Write|MultiEdit',
        hooks: [
          {
            type: 'command',
            command: `node "${hookScript.replace(/(["\\$`])/g, '\\$1')}"`,
          },
        ],
      });
    }
    hooks.PreToolUse = preTool;
    settings.hooks = hooks;
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf8');
    results.push({
      file: '.claude/settings.local.json',
      label: 'حارس منع تضارب الملفات (PreToolUse)',
      status: existed ? 'updated' : 'created',
    });
  } else {
    results.push({
      file: '.claude/settings.local.json',
      label: 'حارس منع تضارب الملفات (يتطلب Node.js)',
      status: 'skipped',
    });
  }

  return results;
}

export interface SetupAgyOptions {
  hubUrl: string;
  roomCode: string;
  token: string;
  agentToken?: string;
  agentId: string;
  owner: string;
  bridgesDir: string;
}

export function setupAntigravityPlugin(opts: SetupAgyOptions): SetupActionResult[] {
  const templateDir = path.join(opts.bridgesDir, 'antigravity-plugin-template');
  if (!fs.existsSync(templateDir)) {
    throw new Error(`Antigravity plugin template missing at ${templateDir}`);
  }
  // Strictly scoped to %USERPROFILE%\.gemini\config\plugins\meshdev (NEVER touches config.json!)
  const targetDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'meshdev');
  const bridgeScript = path.join(opts.bridgesDir, 'antigravity-bridge.mjs').replace(/\\/g, '/');
  const hubUrl = opts.hubUrl.trim().replace(/\/+$/, '');
  const roomCode = opts.roomCode.trim().toUpperCase();
  const token = opts.token.trim();
  const agentToken = opts.agentToken?.trim() || '';

  const existed = fs.existsSync(targetDir);
  const copyRecursive = (src: string, dest: string) => {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      const s = path.join(src, entry.name);
      const d = path.join(dest, entry.name);
      if (entry.isDirectory()) {
        copyRecursive(s, d);
      } else {
        let content = fs.readFileSync(s, 'utf8');
        if (entry.name === 'mcp_config.json') {
          content = JSON.stringify(
            {
              mcpServers: {
                'meshdev-bridge': {
                  command: 'node',
                  args: [bridgeScript],
                  env: {
                    MESHDEV_HUB_URL: hubUrl,
                    MESHDEV_ROOM: roomCode,
                    MESHDEV_TOKEN: token,
                    ...(agentToken ? { MESHDEV_AGENT_TOKEN: agentToken } : {}),
                    MESHDEV_AGENT_ID: opts.agentId,
                    MESHDEV_AGENT_NAME: 'Antigravity',
                    MESHDEV_OWNER: opts.owner,
                  },
                },
              },
            },
            null,
            2
          );
        } else {
          content = content.replace(/__MESHDEV_AGY_BRIDGE_DIST__/g, bridgeScript);
        }
        fs.writeFileSync(d, content, 'utf8');
      }
    }
  };

  copyRecursive(templateDir, targetDir);
  return [
    {
      file: targetDir,
      label: 'تثبيت إضافة MeshDev لبرنامج Antigravity',
      status: existed ? 'updated' : 'created',
      note: 'أعد فتح Antigravity أو فعّل الإضافة من قائمة Plugins',
    },
  ];
}

export function installGitGuard(projectDir: string, bridgesDir: string): SetupActionResult {
  const resolvedDir = path.resolve(projectDir);
  const hooksDir = path.join(resolvedDir, '.git', 'hooks');
  if (!fs.existsSync(hooksDir)) {
    return {
      file: '.git/hooks/pre-commit',
      label: 'حارس Git (المجلد ليس مستودع Git)',
      status: 'skipped',
    };
  }
  const guardScript = path.join(bridgesDir, 'git-pre-commit-guard.mjs').replace(/\\/g, '/');
  const hookPath = path.join(hooksDir, 'pre-commit');
  const marker = '# meshdev-pre-commit-guard';
  const escapedGuard = guardScript.replace(/(["\\$`])/g, '\\$1');
  const snippet = `\n${marker}\nnode "${escapedGuard}" || exit $?\n`;

  if (fs.existsSync(hookPath)) {
    const existing = fs.readFileSync(hookPath, 'utf8');
    if (existing.includes(marker)) {
      return { file: '.git/hooks/pre-commit', label: 'حارس Git مفعّل مسبقاً', status: 'skipped' };
    }
    fs.appendFileSync(hookPath, snippet, 'utf8');
    return { file: '.git/hooks/pre-commit', label: 'تم إضافة حارس Git', status: 'updated' };
  }

  fs.writeFileSync(hookPath, `#!/bin/sh\n${snippet}`, { encoding: 'utf8', mode: 0o755 });
  return { file: '.git/hooks/pre-commit', label: 'تم تفعيل حارس Git', status: 'created' };
}

export interface TunnelHandle {
  stop: () => void;
  getUrl: () => string | null;
}

export function startCloudflareTunnel(
  port: number,
  onUrl: (url: string) => void,
  onLog: (line: string) => void,
  onExit: (code: number | null) => void
): TunnelHandle {
  let publicUrl: string | null = null;
  let stopped = false;
  let exited = false;
  const emitExit = (code: number | null) => {
    if (stopped || exited) return;
    exited = true;
    onExit(code);
  };

  const cloudflaredBin = findKnownWindowsBinary('cloudflared') || 'cloudflared';
  const proc: ChildProcess = spawn(cloudflaredBin, ['tunnel', '--url', `http://127.0.0.1:${port}`], {
    shell: false,
    windowsHide: true,
  });

  const handleChunk = (buf: Buffer) => {
    const text = buf.toString('utf8');
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      onLog(trimmed);
      const match = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i.exec(trimmed);
      if (match && !publicUrl) {
        publicUrl = match[0];
        onUrl(publicUrl);
      }
    }
  };

  proc.stdout?.on('data', handleChunk);
  proc.stderr?.on('data', handleChunk);
  proc.on('error', (err) => {
    onLog(`cloudflared error: ${err.message}`);
    emitExit(1);
  });
  proc.on('close', (code) => {
    emitExit(code);
  });

  return {
    getUrl: () => publicUrl,
    stop: () => {
      stopped = true;
      try {
        proc.kill();
      } catch {
        // ignore
      }
    },
  };
}
