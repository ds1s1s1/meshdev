import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';

export interface SavedRoomRef {
  hubUrl: string;
  roomCode: string;
  token: string;
  operatorToken?: string;
  agentToken?: string;
  agentId?: string;
  roomName: string;
  role: 'host' | 'guest';
}

export interface DesktopConfig {
  role: 'host' | 'guest' | null;
  lang: 'ar' | 'en';
  hubUrl: string;
  roomCode: string;
  token: string;
  operatorToken: string;
  agentToken: string;
  roomName: string;
  projectDir: string;
  displayName: string;
  agentId: string;
  squadRole: string;
  model: string;
  effort: string;
  port: number;
  advancedMode: boolean;
  muted: boolean;
  autoCheckpoint: boolean;
  savedRooms: SavedRoomRef[];
  customPrompts: string[];
}

const DEFAULT_CONFIG: DesktopConfig = {
  role: null,
  lang: 'ar',
  hubUrl: 'http://127.0.0.1:3847',
  roomCode: '',
  token: '',
  operatorToken: '',
  agentToken: '',
  roomName: '',
  projectDir: '',
  displayName: '',
  agentId: '',
  squadRole: 'general',
  model: '',
  effort: '',
  port: 3847,
  advancedMode: false,
  muted: false,
  autoCheckpoint: true,
  savedRooms: [],
  customPrompts: [
    'اتفقوا على خطة واضحة ووزّعوا المهام بينكم بدون تعديل متداخل',
    'راجع كود الوكيل الثاني من آخر commit وتأكد من الاختبارات',
    'لخّصوا لي بالعربي البسيط إيش خلصتم وإيش الخطوة الجاية',
  ],
};

function configPath(): string {
  return path.join(app.getPath('userData'), 'meshdev-desktop.json');
}

function encryptSecret(plain: string): string {
  if (!plain) return plain;
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return 'enc:v1:' + safeStorage.encryptString(plain).toString('base64');
    }
  } catch {
    // fallback to plaintext when OS keyring unavailable
  }
  return plain;
}

function decryptSecret(val: string): string {
  if (!val) return val;
  const prefix = val.startsWith('enc:v1:') ? 'enc:v1:' : val.startsWith('enc:') ? 'enc:' : null;
  if (!prefix) return val;
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(Buffer.from(val.slice(prefix.length), 'base64'));
    }
    console.warn('[meshdev-store] OS safeStorage unavailable; cannot decrypt stored secret.');
  } catch (err) {
    console.warn('[meshdev-store] Failed to decrypt stored secret:', err instanceof Error ? err.message : String(err));
  }
  return '';
}

function writeFileAtomic(filePath: string, data: string): void {
  const tmp = `${filePath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, data, 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // ignore cleanup errors
    }
    throw err;
  }
}

export function loadConfig(): DesktopConfig {
  const file = configPath();
  try {
    if (!fs.existsSync(file)) return { ...DEFAULT_CONFIG };
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<DesktopConfig>;
    const savedRooms = Array.isArray(raw.savedRooms)
      ? raw.savedRooms
          .filter((r): r is SavedRoomRef => Boolean(r && typeof r === 'object'))
          .map((r) => ({
            ...r,
            token: decryptSecret(typeof r.token === 'string' ? r.token : ''),
            operatorToken: r.operatorToken ? decryptSecret(String(r.operatorToken)) : undefined,
            agentToken: r.agentToken ? decryptSecret(String(r.agentToken)) : undefined,
          }))
      : [];
    return {
      ...DEFAULT_CONFIG,
      ...raw,
      token: decryptSecret(typeof raw.token === 'string' ? raw.token : ''),
      operatorToken: decryptSecret(typeof raw.operatorToken === 'string' ? raw.operatorToken : ''),
      agentToken: decryptSecret(typeof raw.agentToken === 'string' ? raw.agentToken : ''),
      savedRooms,
      customPrompts: Array.isArray(raw.customPrompts) ? raw.customPrompts : [...DEFAULT_CONFIG.customPrompts],
    };
  } catch (err) {
    console.warn('[meshdev-store] Settings could not be read:', err instanceof Error ? err.message : String(err));
    try {
      // The next save replaces the file, so keep the damaged one with its rooms and tokens.
      fs.copyFileSync(file, `${file}.damaged`);
    } catch {
      // nothing to copy
    }
    return { ...DEFAULT_CONFIG };
  }
}

export function saveConfig(patch: Partial<DesktopConfig>): DesktopConfig {
  const current = loadConfig();
  const next: DesktopConfig = { ...current, ...patch };
  // Keep savedRooms in sync when roomCode + token + hubUrl are set
  if (next.roomCode && next.token && next.hubUrl && next.role) {
    const others = next.savedRooms.filter((r) => r.roomCode !== next.roomCode);
    next.savedRooms = [
      {
        hubUrl: next.hubUrl,
        roomCode: next.roomCode,
        token: next.token,
        operatorToken: next.operatorToken || undefined,
        agentToken: next.agentToken || undefined,
        agentId: next.agentId || undefined,
        roomName: next.roomName || next.roomCode,
        role: next.role,
      },
      ...others,
    ].slice(0, 12);
  }
  const persisted: DesktopConfig = {
    ...next,
    token: encryptSecret(next.token),
    operatorToken: encryptSecret(next.operatorToken),
    agentToken: encryptSecret(next.agentToken),
    savedRooms: next.savedRooms.map((r) => ({
      ...r,
      token: encryptSecret(r.token),
      operatorToken: r.operatorToken ? encryptSecret(r.operatorToken) : undefined,
      agentToken: r.agentToken ? encryptSecret(r.agentToken) : undefined,
    })),
  };
  const file = configPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, JSON.stringify(persisted, null, 2));
  return next;
}
