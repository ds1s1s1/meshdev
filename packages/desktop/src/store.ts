import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

export interface SavedRoomRef {
  hubUrl: string;
  roomCode: string;
  token: string;
  roomName: string;
  role: 'host' | 'guest';
}

export interface DesktopConfig {
  role: 'host' | 'guest' | null;
  lang: 'ar' | 'en';
  hubUrl: string;
  roomCode: string;
  token: string;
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

export function loadConfig(): DesktopConfig {
  try {
    const file = configPath();
    if (!fs.existsSync(file)) return { ...DEFAULT_CONFIG };
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<DesktopConfig>;
    return {
      ...DEFAULT_CONFIG,
      ...raw,
      savedRooms: Array.isArray(raw.savedRooms) ? raw.savedRooms : [],
      customPrompts: Array.isArray(raw.customPrompts) ? raw.customPrompts : [...DEFAULT_CONFIG.customPrompts],
    };
  } catch {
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
        roomName: next.roomName || next.roomCode,
        role: next.role,
      },
      ...others,
    ].slice(0, 12);
  }
  const file = configPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8');
  return next;
}
