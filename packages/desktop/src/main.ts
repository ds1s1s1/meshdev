import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, dialog, Menu, nativeTheme, protocol, safeStorage, session, shell, Tray } from 'electron';
import { registerHandlers } from './handlers.js';
import type { Emit } from './ipc.js';
import { say, setLang } from './messages.js';
import { Rooms } from './rooms.js';
import { runSmokeTest } from './smoke.js';
import { Store } from './store.js';

const IS_SMOKE_TEST = process.argv.includes('--smoke-test');
const ORIGIN = 'meshdev://app';
const PAGE = `${ORIGIN}/index.html`;
const QUIT_LIMIT_MS = 5000;

// Before anything asks for the folder: a test must not write into the user's own settings.
const dataDir = IS_SMOKE_TEST ? fs.mkdtempSync(path.join(os.tmpdir(), 'meshdev-smoke-')) : app.commandLine.getSwitchValue('user-data-dir');
if (dataDir) app.setPath('userData', path.resolve(dataDir));

protocol.registerSchemesAsPrivileged([
  { scheme: 'meshdev', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

const appRoot = path.join(__dirname, '..');
const iconPath = app.isPackaged ? path.join(process.resourcesPath, 'icon.png') : path.join(appRoot, 'build', 'icon.png');
const iconFile = fs.existsSync(iconPath) ? iconPath : undefined;

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let rooms: Rooms | null = null;
let quitting = false;
let ending = false;

const emit: Emit = (event, payload) => {
  if (win && !win.isDestroyed()) win.webContents.send(`event:${event}`, payload);
};

function serveRenderer(): void {
  const root = path.join(appRoot, 'renderer');
  protocol.handle('meshdev', async (request) => {
    const { hostname, pathname } = new URL(request.url);
    if (hostname !== 'app') return new Response('Forbidden', { status: 403 });
    let file: string;
    try {
      file = path.resolve(root, `.${decodeURIComponent(pathname)}`);
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
    if (!file.startsWith(root + path.sep)) return new Response('Forbidden', { status: 403 });
    try {
      return new Response(await fs.promises.readFile(file), {
        headers: { 'Content-Type': MIME_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream' },
      });
    } catch {
      return new Response('Not Found', { status: 404 });
    }
  });
}

/** The bridges run from the user's own editor, so they need a path that survives updates of a portable app. */
function installBridges(): string {
  if (!app.isPackaged) return path.join(appRoot, 'resources', 'bridges');
  const target = path.join(app.getPath('userData'), 'bridges');
  fs.cpSync(path.join(process.resourcesPath, 'bridges'), target, { recursive: true, force: true });
  return target;
}

function openLink(url: string): void {
  if (/^https:\/\//i.test(url)) void shell.openExternal(url);
}

function createWindow(): BrowserWindow {
  const created = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 900,
    minHeight: 600,
    frame: false,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#14161A' : '#FFFFFF',
    icon: iconFile,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  created.webContents.setWindowOpenHandler(({ url }) => {
    openLink(url);
    return { action: 'deny' };
  });
  created.webContents.on('will-navigate', (event) => {
    if (event.url === PAGE) return;
    event.preventDefault();
    openLink(event.url);
  });
  created.on('maximize', () => emit('windowMaximized', true));
  created.on('unmaximize', () => emit('windowMaximized', false));
  created.on('close', (event) => {
    if (quitting || !tray) return;
    event.preventDefault();
    created.hide();
  });
  if (!IS_SMOKE_TEST) created.once('ready-to-show', () => created.show());
  return created;
}

function showWindow(): void {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function quit(): void {
  quitting = true;
  app.quit();
}

/** Made when it opens, so it always has the newest rooms and the current language. */
function trayMenu(): Menu {
  const recent = rooms?.list().slice(0, 5) ?? [];
  return Menu.buildFromTemplate([
    { label: say('افتح MeshDev', 'Open MeshDev'), click: showWindow },
    { type: 'separator' },
    ...recent.map((room) => ({
      label: room.roomName.replaceAll('&', '&&'),
      click: () => {
        showWindow();
        emit('openRoom', { roomCode: room.roomCode });
      },
    })),
    ...(recent.length > 0 ? [{ type: 'separator' as const }] : []),
    { label: say('وقّف وكلائي', 'Stop my agents'), enabled: Boolean(rooms?.agents.seat), click: () => rooms?.agents.interruptAll() },
    { label: say('إغلاق نهائي', 'Quit'), click: quit },
  ]);
}

function createTray(): void {
  // Without a tray icon there is no way back to a hidden window, so closing it quits.
  if (!iconFile) return;
  tray = new Tray(iconFile);
  tray.setToolTip('MeshDev');
  tray.on('click', showWindow);
  tray.on('right-click', () => tray?.popUpContextMenu(trayMenu()));
}

async function start(): Promise<void> {
  const userData = app.getPath('userData');
  const vault = safeStorage.isEncryptionAvailable()
    ? { encrypt: (plain: string) => safeStorage.encryptString(plain), decrypt: (sealed: Buffer) => safeStorage.decryptString(sealed) }
    : null;
  const store = new Store(userData, vault);
  setLang(store.data.lang);
  rooms = new Rooms(
    store,
    {
      data: userData,
      webUi: app.isPackaged ? path.join(process.resourcesPath, 'web-ui') : path.join(appRoot, '..', 'web-ui'),
      bridges: installBridges,
    },
    emit
  );

  serveRenderer();
  // The page only copies text and talks to the hub. Everything else a web page may ask for is refused.
  const allowed = new Set(['clipboard-sanitized-write', 'local-network', 'local-network-access', 'loopback-network']);
  session.defaultSession.setPermissionRequestHandler((_page, permission, answer) => answer(allowed.has(permission)));

  registerHandlers(
    {
      get: () => win,
      show: showWindow,
      close: () => (tray ? win?.hide() : quit()),
      icon: iconFile,
      origin: ORIGIN,
      emit,
    },
    store,
    rooms
  );

  win = createWindow();
  if (IS_SMOKE_TEST) {
    await runSmokeTest(win, PAGE);
    return;
  }
  createTray();
  // People who connected their editor with an older version keep using these files.
  if (app.isPackaged && fs.existsSync(path.join(userData, 'bridges'))) {
    try {
      installBridges();
    } catch (err) {
      console.error('[meshdev] could not update the editor bridges:', err);
    }
  }
  // A reload while the page is still opening aborts the first load. The second one goes on.
  await win.loadURL(PAGE).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ERR_ABORTED') throw err;
  });
  if (store.setAside) {
    void dialog.showMessageBox(win, {
      type: 'warning',
      message: say('ملف الإعدادات كان تالف', 'The settings file was damaged'),
      detail: say(`بعض الغرف المحفوظة ما انقرت. ما حذفنا شي، هذه نسخة من الملف القديم:\n${store.setAside}`, `Some saved rooms could not be read. Nothing was deleted. This is a copy of the old file:\n${store.setAside}`),
    });
  }
}

async function finish(code: number): Promise<void> {
  if (ending) return;
  ending = true;
  quitting = true;
  // Something that never closes must not keep the app running in the background.
  await Promise.race([rooms?.close().catch(console.error), new Promise((resolve) => setTimeout(resolve, QUIT_LIMIT_MS))]);
  // Electron can take seconds to go away. Opening MeshDev again in that time must work.
  app.releaseSingleInstanceLock();
  app.exit(code);
}

app.on('before-quit', (event) => {
  event.preventDefault();
  win?.hide();
  void finish(0);
});

app.on('window-all-closed', () => app.quit());

if (!IS_SMOKE_TEST && !app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  app.on('second-instance', showWindow);
  app
    .whenReady()
    .then(start)
    .then(() => (IS_SMOKE_TEST ? finish(0) : undefined))
    .catch((err: unknown) => {
      console.error(IS_SMOKE_TEST ? 'SMOKE_TEST_FAILED:' : '[meshdev]', err);
      if (!IS_SMOKE_TEST) dialog.showErrorBox('MeshDev', err instanceof Error ? err.message : String(err));
      return finish(1);
    });
}
