import fs from 'node:fs';
import path from 'node:path';
import { ignoreLocally } from './git-ops.js';
import { say, UserError } from './messages.js';

/** The seat the user's own editor window takes in the room. */
export interface EditorSeat {
  hubUrl: string;
  roomCode: string;
  agentId: string;
  agentToken: string;
  name: string;
  owner: string;
}

type Json = Record<string, unknown>;

const asObject = (value: unknown): Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...(value as Json) } : {};

/** Missing file: empty object. Unreadable file: stop, because writing would lose what the user has in it. */
function readJson(file: string): Json {
  if (!fs.existsSync(file)) return {};
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return parsed as Json;
  } catch {
    // falls through to the message below
  }
  throw new UserError(
    say(
      `الملف ${file} فيه خطأ وما نقدر نقرأه، فما غيّرنا فيه شي. صلّحه أو انقله، ثم جرّب.`,
      `${file} has a mistake in it and cannot be read, so nothing was changed. Fix it or move it, then try again.`
    )
  );
}

function writeJson(file: string, value: Json): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function bridge(node: string, script: string, seat: EditorSeat): Json {
  return {
    command: node,
    args: [script],
    env: {
      MESHDEV_HUB_URL: seat.hubUrl,
      MESHDEV_ROOM: seat.roomCode,
      MESHDEV_TOKEN: seat.agentToken,
      MESHDEV_AGENT_TOKEN: seat.agentToken,
      MESHDEV_AGENT_ID: seat.agentId,
      MESHDEV_AGENT_NAME: seat.name,
      MESHDEV_OWNER: seat.owner,
    },
  };
}

/** Version 0.1 added a lock check that speaks as the editor, so it blocks the agents this app runs in the same folder. */
function withoutOldHook(settings: Json): Json | null {
  const hooks = asObject(settings.hooks);
  if (!Array.isArray(hooks.PreToolUse)) return null;
  const kept = hooks.PreToolUse.filter((entry) => !JSON.stringify(entry).includes('claude-lock-hook.mjs'));
  if (kept.length === hooks.PreToolUse.length) return null;
  const { PreToolUse: _old, ...otherHooks } = hooks;
  return {
    ...settings,
    hooks: kept.length > 0 ? { ...otherHooks, PreToolUse: kept } : otherHooks,
    env: Object.fromEntries(Object.entries(asObject(settings.env)).filter(([key]) => !key.startsWith('MESHDEV_'))),
  };
}

export async function connectClaude(projectDir: string, bridgesDir: string, node: string | null, seat: EditorSeat): Promise<void> {
  const mcpFile = path.join(projectDir, '.mcp.json');
  const settingsFile = path.join(projectDir, '.claude', 'settings.local.json');
  // Both are read before anything is written, so a broken file leaves the folder as it was.
  const mcp = readJson(mcpFile);
  const settings = withoutOldHook(readJson(settingsFile));

  // One entry only: "meshdev-channel" from 0.1 offered the same tools a second time.
  const { 'meshdev-channel': _old, ...servers } = asObject(mcp.mcpServers);
  servers.meshdev = node
    ? { type: 'stdio', ...bridge(node, path.join(bridgesDir, 'claude-channel.mjs'), seat) }
    : {
        type: 'http',
        url: `${seat.hubUrl}/mcp`,
        headers: { Authorization: `Bearer ${seat.agentToken}`, 'x-meshdev-room': seat.roomCode },
      };
  // The file holds the seat's token, so it must not end up in a commit.
  await ignoreLocally(projectDir, '.mcp.json');
  writeJson(mcpFile, { ...mcp, mcpServers: servers });
  if (settings) writeJson(settingsFile, settings);

  const skillDir = path.join(projectDir, '.claude', 'skills', 'meshdev-collab');
  fs.mkdirSync(skillDir, { recursive: true });
  fs.copyFileSync(path.join(bridgesDir, 'claude-skill.md'), path.join(skillDir, 'SKILL.md'));
}

/** Writes only inside the `meshdev` plugin folder. Antigravity's own config.json is never opened. */
export function connectAntigravity(homeDir: string, bridgesDir: string, node: string, seat: EditorSeat): void {
  const target = path.join(homeDir, '.gemini', 'config', 'plugins', 'meshdev');
  const configFile = path.join(target, 'mcp_config.json');
  const config = readJson(configFile);
  const template = path.join(bridgesDir, 'antigravity-plugin-template');
  fs.cpSync(template, target, { recursive: true, filter: (src) => path.basename(src) !== 'mcp_config.json' });
  writeJson(configFile, {
    ...config,
    mcpServers: {
      ...asObject(config.mcpServers),
      'meshdev-bridge': bridge(node, path.join(bridgesDir, 'antigravity-bridge.mjs'), seat),
    },
  });
}
