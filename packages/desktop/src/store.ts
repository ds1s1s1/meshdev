import fs from 'node:fs';
import path from 'node:path';
import { AgentRoleSchema, SafeCliTokenSchema } from '@meshdev/protocol';
import { z } from 'zod';
import type { Runtime } from './api.js';

/** The operating system's encryption, or null where it is not available. */
export interface Vault {
  encrypt(plain: string): Buffer;
  decrypt(sealed: Buffer): string;
}

const RuntimeSchema = z.enum(['claude-code', 'antigravity']);

const StoredAgentSchema = z.object({
  agentId: SafeCliTokenSchema,
  name: z.string().min(1).max(64),
  runtime: RuntimeSchema,
  role: AgentRoleSchema.catch('general'),
  model: z.string().catch(''),
  effort: z.string().catch(''),
  access: z.enum(['read', 'edit', 'full']).catch('read'),
  projectDir: z.string(),
  autoStart: z.boolean().catch(false),
  sealedToken: z.string().optional(),
  sessionId: z.string().optional(),
});
export type StoredAgent = z.infer<typeof StoredAgentSchema>;

const StoredRoomSchema = z.object({
  roomCode: z.string().min(3).max(32),
  roomName: z.string(),
  isHost: z.boolean(),
  hubUrl: z.string(),
  /** Guests only. The host reads its own tokens from the room database. */
  sealedInvite: z.string().catch(''),
  projectDir: z.string(),
  lastOpenedAt: z.string(),
  /** Friends were invited over the network, so the room must be reachable again after a restart. */
  shared: z.boolean().catch(false),
  agents: z.array(StoredAgentSchema),
  /** Seats of the user's own editor windows, made by connectEditor. */
  editors: z.partialRecord(RuntimeSchema, z.object({ agentId: z.string(), sealedToken: z.string() })).catch({}),
});
export type StoredRoom = z.infer<typeof StoredRoomSchema>;

const ConfigSchema = z.object({
  version: z.literal(2),
  lang: z.enum(['ar', 'en']).catch('ar'),
  ownerName: z.string().catch(''),
  muted: z.boolean().catch(false),
  port: z.number().int().min(1024).max(65535).catch(3847),
  rooms: z.array(z.unknown()),
});
type Config = Omit<z.infer<typeof ConfigSchema>, 'rooms'> & { rooms: StoredRoom[] };

const text = (value: unknown) => (typeof value === 'string' ? value : '');

function runtimeOf(agentId: string): Runtime | null {
  if (/^claude/i.test(agentId)) return 'claude-code';
  return /^(?:agy|antigravity)/i.test(agentId) ? 'antigravity' : null;
}

/** Version 0.1 kept one folder and one agent for the whole app, plus a list of rooms. */
function fromVersion1(old: Record<string, unknown>, lastOpenedAt: string): unknown {
  const list = Array.isArray(old.savedRooms) ? (old.savedRooms as unknown[]) : [];
  const refs = list.filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null);
  if (text(old.roomCode) && text(old.token) && text(old.role) && !refs.some((r) => r.roomCode === old.roomCode)) refs.unshift(old);

  const agentId = text(old.agentId);
  const runtime = runtimeOf(agentId);
  return {
    version: 2,
    lang: old.lang,
    ownerName: old.displayName,
    muted: old.muted,
    port: old.port,
    rooms: refs.map((ref) => ({
      roomCode: ref.roomCode,
      roomName: text(ref.roomName) || text(ref.roomCode),
      isHost: ref.role === 'host',
      hubUrl: text(ref.hubUrl),
      sealedInvite: text(ref.token),
      projectDir: text(old.projectDir),
      lastOpenedAt,
      agents:
        runtime && text(ref.agentToken) && text(old.projectDir)
          ? [
              {
                agentId,
                name: runtime === 'claude-code' ? 'Claude' : 'Antigravity',
                runtime,
                role: old.squadRole,
                access: 'edit',
                projectDir: old.projectDir,
                autoStart: true,
                sealedToken: ref.agentToken,
              },
            ]
          : [],
    })),
  };
}

export class Store {
  readonly data: Config;
  /** Path of the copy made of a settings file that could not be read, for telling the user. */
  readonly setAside: string | null = null;
  private readonly file: string;

  constructor(
    dir: string,
    private readonly vault: Vault | null
  ) {
    this.file = path.join(dir, 'meshdev-desktop.json');
    this.data = { ...ConfigSchema.parse({ version: 2, rooms: [] }), rooms: [] };
    if (!fs.existsSync(this.file)) return;

    const raw = fs.readFileSync(this.file, 'utf8');
    let config: z.infer<typeof ConfigSchema>;
    let isOld = false;
    try {
      const parsed = z.record(z.string(), z.unknown()).parse(JSON.parse(raw.replace(/^\uFEFF/, '')));
      isOld = !('version' in parsed);
      config = ConfigSchema.parse(isOld ? fromVersion1(parsed, fs.statSync(this.file).mtime.toISOString()) : parsed);
    } catch {
      // Throws when the file cannot be moved, so the app never starts writing over it.
      this.setAside = this.copyName('broken');
      fs.renameSync(this.file, this.setAside);
      return;
    }
    const rooms = config.rooms.flatMap((room) => StoredRoomSchema.safeParse(room).data ?? []);
    this.data = { ...config, rooms };
    if (rooms.length < config.rooms.length) this.setAside = this.copyName('broken');
    const copy = this.setAside ?? (isOld ? this.copyName('0.1') : null);
    if (copy) {
      fs.copyFileSync(this.file, copy);
      this.save();
    }
  }

  private copyName(tag: string): string {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    return this.file.replace(/\.json$/, `.${tag}-${stamp}.json`);
  }

  save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(temp, this.file);
  }

  room(roomCode: string): StoredRoom | undefined {
    return this.data.rooms.find((r) => r.roomCode === roomCode);
  }

  seal(plain: string): string {
    return this.vault ? `enc:v1:${this.vault.encrypt(plain).toString('base64')}` : plain;
  }

  /** Empty when the secret was sealed by another Windows account. The sealed text stays in the file. */
  unseal(sealed = ''): string {
    const body = /^enc:(?:v1:)?(.*)$/s.exec(sealed)?.[1];
    if (body === undefined) return sealed;
    try {
      return this.vault?.decrypt(Buffer.from(body, 'base64')) ?? '';
    } catch {
      return '';
    }
  }
}
