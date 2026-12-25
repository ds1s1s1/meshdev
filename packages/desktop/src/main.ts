import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, protocol, screen, shell, Tray } from 'electron';
import { z } from 'zod';
import { startHubServer, type HubHandle } from '../../hub/src/server.js';
import { decodeInviteCode, encodeInviteCode, RoomModeSchema, SafeCliTokenSchema } from '@meshdev/protocol';
import { AgentRunnerController, launchClaudeInteractiveWindow } from './agent-runner.js';
import { runHealthDoctor } from './doctor.js';
import {
  commitAndPush,
  createSafetyCheckpoint,
  createTaskBranch,
  fetchTeamBranches,
  getBranchDiff,
  getGitStatus,
  mergeBranchSafe,
  rollbackLastCheckpoint,
} from './git-ops.js';
import { generateQrSvg } from './qr.js';
import { loadConfig, saveConfig } from './store.js';
import {
  detectSystemInfo,
  installGitGuard,
  setupAntigravityPlugin,
  setupClaudeProject,
  startCloudflareTunnel,
  type TunnelHandle,
} from './system.js';

const IS_SMOKE_TEST = process.argv.includes('--smoke-test');
const RENDERER_ORIGIN = 'meshdev://app';
const RENDERER_URL = `${RENDERER_ORIGIN}/index.html`;

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'meshdev',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
]);

const RENDERER_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let hubHandle: HubHandle | null = null;
let hubStarting: Promise<HubHandle> | null = null;
let tunnelHandle: TunnelHandle | null = null;
let runner: AgentRunnerController | null = null;
let isQuitting = false;

function getIconPath(): string {
  const candidates = [
    path.join(app.getAppPath(), 'build', 'icon.png'),
    path.join(__dirname, '..', 'build', 'icon.png'),
    path.join(process.resourcesPath, 'icon.png'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
}

const HttpUrlSchema = z
  .string()
  .url()
  .max(300)
  .refine((u) => /^https?:\/\//i.test(u), 'URL must use http:// or https://');

function getBridgesDir(): string {
  if (app.isPackaged) {
    const srcDir = path.join(process.resourcesPath, 'bridges');
    const persistDir = path.join(app.getPath('userData'), 'bridges');
    try {
      fs.mkdirSync(persistDir, { recursive: true });
      fs.cpSync(srcDir, persistDir, { recursive: true, force: true });
      return persistDir;
    } catch (err) {
      if (fs.existsSync(path.join(persistDir, 'claude-channel.mjs'))) {
        console.warn('[meshdev-main] Bridge sync failed; reusing existing persisted bridges:', err);
        return persistDir;
      }
      throw new Error(`Failed to persist bridges to ${persistDir}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return path.join(__dirname, '..', 'resources', 'bridges');
}

function getWebUiDir(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'web-ui') : path.join(__dirname, '..', '..', 'web-ui');
}

function getRendererDir(): string {
  return path.resolve(__dirname, '..', 'renderer');
}

function registerRendererProtocol() {
  const rendererDir = getRendererDir();
  protocol.handle('meshdev', async (request) => {
    let reqUrl: URL;
    let pathname: string;
    try {
      reqUrl = new URL(request.url);
      pathname = decodeURIComponent(reqUrl.pathname);
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
    if (reqUrl.hostname !== 'app') {
      return new Response('Forbidden', { status: 403 });
    }
    const relPath = pathname === '/' || pathname === '' ? 'index.html' : pathname.replace(/^\/+/, '');
    const target = path.resolve(rendererDir, relPath);
    if (!target.startsWith(rendererDir + path.sep)) {
      return new Response('Forbidden', { status: 403 });
    }
    if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
      return new Response('Not Found', { status: 404 });
    }
    const data = await fs.promises.readFile(target);
    const ext = path.extname(target).toLowerCase();
    return new Response(data, {
      status: 200,
      headers: { 'Content-Type': RENDERER_MIME_TYPES[ext] ?? 'application/octet-stream' },
    });
  });
}

function sendToRenderer(channel: string, payload: unknown) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function showOsNotification(title: string, body: string) {
  try {
    if (loadConfig().muted) return;
    if (Notification.isSupported()) {
      new Notification({ title, body, icon: fs.existsSync(getIconPath()) ? getIconPath() : undefined }).show();
    }
  } catch {
    // ignore OS notification errors
  }
}

async function cleanup() {
  if (runner) runner.stop();
  if (tunnelHandle) {
    tunnelHandle.stop();
    tunnelHandle = null;
  }
  if (hubHandle) {
    const h = hubHandle;
    hubHandle = null;
    await h.close();
  }
}

function createWindow(showOnReady = true): BrowserWindow {
  // A 1366x768 laptop at 125% has only about 1090x570 left for windows.
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const win = new BrowserWindow({
    width: Math.min(1400, workArea.width),
    height: Math.min(880, workArea.height),
    minWidth: Math.min(900, workArea.width),
    minHeight: Math.min(560, workArea.height),
    frame: false,
    show: false,
    backgroundColor: '#0E1013',
    icon: fs.existsSync(getIconPath()) ? getIconPath() : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (url !== RENDERER_URL) {
      event.preventDefault();
      if (/^https:\/\//i.test(url)) void shell.openExternal(url);
    }
  });

  win.on('maximize', () => sendToRenderer('event:window-maximized', true));
  win.on('unmaximize', () => sendToRenderer('event:window-maximized', false));

  win.on('close', (event) => {
    if (!isQuitting && !IS_SMOKE_TEST && tray) {
      event.preventDefault();
      win.hide();
    }
  });

  win.once('ready-to-show', () => {
    if (showOnReady) win.show();
  });

  void win.loadURL(RENDERER_URL);
  return win;
}

function setupTray() {
  const iconFile = getIconPath();
  if (!fs.existsSync(iconFile)) return;
  try {
    tray = new Tray(iconFile);
    tray.setToolTip('MeshDev');
    // Built on every click so that it follows the language of the app.
    tray.on('right-click', () => {
      const isEn = loadConfig().lang === 'en';
      tray?.popUpContextMenu(
        Menu.buildFromTemplate([
          {
            label: isEn ? 'Show MeshDev' : 'إظهار MeshDev',
            click: () => {
              mainWindow?.show();
              mainWindow?.focus();
            },
          },
          { type: 'separator' },
          {
            label: isEn ? 'Quit' : 'إنهاء البرنامج',
            click: () => {
              isQuitting = true;
              app.quit();
            },
          },
        ])
      );
    });
    tray.on('double-click', () => {
      mainWindow?.show();
      mainWindow?.focus();
    });
  } catch {
    tray = null;
  }
}

/** Two quick clicks must not start two hubs on the same port. */
async function ensureHub(port: number, host: string): Promise<HubHandle> {
  if (hubHandle) return hubHandle;
  hubStarting ??= startHubServer({
    port,
    host,
    dbPath: path.join(app.getPath('userData'), 'data', 'meshdev.sqlite'),
    webUiDir: getWebUiDir(),
  });
  try {
    hubHandle = await hubStarting;
    return hubHandle;
  } finally {
    hubStarting = null;
  }
}

function registerIpcHandlers() {
  runner = new AgentRunnerController(
    (entry) => sendToRenderer('event:agent-log', entry),
    (status) => sendToRenderer('event:agent-status', status),
    (title, body) => {
      if (mainWindow && !mainWindow.isFocused()) showOsNotification(title, body);
    }
  );

  ipcMain.handle('window:minimize', () => mainWindow?.minimize());
  ipcMain.handle('window:maximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return false;
    }
    mainWindow.maximize();
    return true;
  });
  ipcMain.handle('window:close', () => {
    if (!tray) {
      isQuitting = true;
      mainWindow?.close();
      app.quit();
      return;
    }
    mainWindow?.close();
  });
  ipcMain.handle('window:is-maximized', () => mainWindow?.isMaximized() ?? false);

  ipcMain.handle('config:get', () => loadConfig());
  ipcMain.handle('config:save', (_ev, rawPatch) => {
    const schema = z.object({
      role: z.enum(['host', 'guest']).nullable().optional(),
      lang: z.enum(['ar', 'en']).optional(),
      hubUrl: HttpUrlSchema.optional(),
      roomCode: z.string().max(32).optional(),
      token: z.string().max(256).optional(),
      operatorToken: z.string().max(256).optional(),
      agentToken: z.string().max(256).optional(),
      roomName: z.string().max(120).optional(),
      projectDir: z.string().max(500).optional(),
      displayName: z.string().max(64).optional(),
      agentId: SafeCliTokenSchema.optional(),
      squadRole: z.string().max(32).optional(),
      model: SafeCliTokenSchema.optional(),
      effort: SafeCliTokenSchema.optional(),
      port: z.number().int().min(1024).max(65535).optional(),
      advancedMode: z.boolean().optional(),
      muted: z.boolean().optional(),
      autoCheckpoint: z.boolean().optional(),
      savedRooms: z
        .array(
          z.object({
            hubUrl: HttpUrlSchema,
            roomCode: z.string().max(32),
            token: z.string().max(256),
            operatorToken: z.string().max(256).optional(),
            agentToken: z.string().max(256).optional(),
            agentId: SafeCliTokenSchema.optional(),
            roomName: z.string().max(120),
            role: z.enum(['host', 'guest']),
          })
        )
        .max(12)
        .optional(),
      customPrompts: z.array(z.string().max(400)).max(20).optional(),
    });
    return saveConfig(schema.parse(rawPatch ?? {}));
  });

  ipcMain.handle('hub:status', () => ({
    running: Boolean(hubHandle),
    port: hubHandle?.port ?? null,
    host: hubHandle?.host ?? null,
    url: hubHandle?.url ?? null,
    tunnelUrl: tunnelHandle?.getUrl() ?? null,
  }));

  ipcMain.handle('hub:start', async (_ev, rawOpts) => {
    const parsed = z
      .object({ port: z.number().int().min(0).max(65535).optional(), bindAll: z.boolean().optional() })
      .parse(rawOpts ?? {});

    const hub = await ensureHub(parsed.port ?? 3847, parsed.bindAll === true ? '0.0.0.0' : '127.0.0.1');
    return {
      running: true,
      port: hub.port,
      host: hub.host,
      url: hub.url,
      tunnelUrl: tunnelHandle?.getUrl() ?? null,
    };
  });

  ipcMain.handle('hub:stop', async () => {
    if (tunnelHandle) {
      tunnelHandle.stop();
      tunnelHandle = null;
    }
    if (hubHandle) {
      await hubHandle.close();
      hubHandle = null;
    }
    return { running: false };
  });

  ipcMain.handle('hub:create-room', async (_ev, rawOpts) => {
    const parsed = z
      .object({
        name: z.string().min(1).max(120).optional(),
        mode: RoomModeSchema.optional(),
        turnBudget: z.number().int().min(1).max(500).optional(),
      })
      .parse(rawOpts ?? {});

    const hub = await ensureHub(3847, '127.0.0.1');
    const created = hub.engine.createRoom(parsed);
    return { ...created, hubUrl: hub.url, port: hub.port };
  });

  ipcMain.handle('invite:encode', (_ev, rawPayload) => {
    const schema = z.object({
      hubUrl: HttpUrlSchema,
      roomCode: z.string().min(3).max(32),
      token: z.string().min(6).max(256),
      roomName: z.string().max(120).optional(),
    });
    return encodeInviteCode(schema.parse(rawPayload));
  });

  ipcMain.handle('invite:decode', (_ev, rawText) => decodeInviteCode(z.string().min(1).max(8000).parse(rawText)));

  ipcMain.handle('invite:qr', (_ev, rawText) => {
    const text = z.string().min(1).max(271).parse(rawText);
    return generateQrSvg(text, 4, 2);
  });

  ipcMain.handle('system:detect', () => detectSystemInfo());

  ipcMain.handle('doctor:run', (_ev, rawOpts) => {
    const parsed = z
      .object({
        hubUrl: HttpUrlSchema,
        roomCode: z.string().optional(),
        token: z.string().optional(),
        projectDir: z.string().optional(),
        role: z.enum(['host', 'guest']).nullable().optional(),
      })
      .parse(rawOpts);
    return runHealthDoctor(parsed);
  });

  ipcMain.handle('tunnel:start', (_ev, rawPort) => {
    const port = z.number().int().min(1).max(65535).parse(rawPort ?? hubHandle?.port ?? 3847);
    if (tunnelHandle) {
      tunnelHandle.stop();
      tunnelHandle = null;
    }
    tunnelHandle = startCloudflareTunnel(
      port,
      (url) => sendToRenderer('event:tunnel', { status: 'ready', url }),
      (line) => sendToRenderer('event:tunnel', { status: 'log', line }),
      (code) => {
        tunnelHandle = null;
        sendToRenderer('event:tunnel', { status: 'stopped', code });
      }
    );
    return { started: true };
  });

  ipcMain.handle('tunnel:stop', () => {
    if (tunnelHandle) {
      tunnelHandle.stop();
      tunnelHandle = null;
    }
    sendToRenderer('event:tunnel', { status: 'stopped', code: 0 });
    return { stopped: true };
  });

  ipcMain.handle('system:open-external', (_ev, rawUrl) => {
    const url = z.string().url().parse(rawUrl);
    if (!/^https:\/\//i.test(url)) throw new Error('Only https:// external URLs are allowed');
    return shell.openExternal(url);
  });

  ipcMain.handle('system:open-folder', (_ev, rawDir) => {
    const dir = z.string().min(1).parse(rawDir);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      throw new Error('Target path is not an existing directory');
    }
    return shell.openPath(dir);
  });

  ipcMain.handle('report:save', async (_ev, rawOpts) => {
    const parsed = z
      .object({
        defaultName: z.string().min(1).max(120),
        content: z.string().max(5 * 1024 * 1024),
        format: z.enum(['md', 'html']),
      })
      .parse(rawOpts);
    const safeName = path.basename(parsed.defaultName).replace(/[^A-Za-z0-9._-]/g, '_');
    const res = await dialog.showSaveDialog(mainWindow ?? undefined!, {
      title: 'حفظ تقرير الجلسة',
      defaultPath: safeName || `meshdev-report.${parsed.format}`,
      filters: [{ name: parsed.format.toUpperCase(), extensions: [parsed.format] }],
    });
    if (res.canceled || !res.filePath) return { saved: false };
    fs.writeFileSync(res.filePath, parsed.content, 'utf8');
    return { saved: true, path: res.filePath };
  });

  ipcMain.handle('dialog:pick-folder', async () => {
    const result = await dialog.showOpenDialog(mainWindow ?? undefined!, {
      title: loadConfig().lang === 'en' ? 'Choose the project folder' : 'اختر مجلد المشروع',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('setup:claude', async (_ev, rawOpts) => {
    const parsed = z
      .object({
        projectDir: z.string().min(1),
        hubUrl: HttpUrlSchema,
        roomCode: z.string().min(3).max(32),
        token: z.string().min(6).max(256),
        agentToken: z.string().min(6).max(256).optional(),
        agentId: SafeCliTokenSchema.default('claude-pc2'),
        owner: z.string().min(1).max(64).default('friend'),
        installGitHook: z.boolean().default(true),
      })
      .parse(rawOpts);

    const sys = await detectSystemInfo();
    const bridgesDir = getBridgesDir();
    const results = setupClaudeProject({
      projectDir: parsed.projectDir,
      hubUrl: parsed.hubUrl,
      roomCode: parsed.roomCode,
      token: parsed.token,
      agentToken: parsed.agentToken,
      agentId: parsed.agentId,
      owner: parsed.owner,
      bridgesDir,
      hasNode: sys.tools.node.installed,
    });
    if (parsed.installGitHook && sys.tools.node.installed) {
      results.push(installGitGuard(parsed.projectDir, bridgesDir));
    }
    return { results, system: sys };
  });

  ipcMain.handle('setup:antigravity', (_ev, rawOpts) => {
    const parsed = z
      .object({
        hubUrl: HttpUrlSchema,
        roomCode: z.string().min(3).max(32),
        token: z.string().min(6).max(256),
        agentToken: z.string().min(6).max(256).optional(),
        agentId: SafeCliTokenSchema.default('antigravity-pc1'),
        owner: z.string().min(1).max(64).default('host'),
      })
      .parse(rawOpts);
    return { results: setupAntigravityPlugin({ ...parsed, bridgesDir: getBridgesDir() }) };
  });

  // Zero-terminal Git Operations
  ipcMain.handle('git:status', (_ev, dir) => getGitStatus(z.string().min(1).parse(dir)));
  ipcMain.handle('git:branch', (_ev, raw) => {
    const p = z.object({ projectDir: z.string().min(1), owner: z.string().min(1), taskId: z.string().min(1) }).parse(raw);
    return createTaskBranch(p.projectDir, p.owner, p.taskId);
  });
  ipcMain.handle('git:commit-push', (_ev, raw) => {
    const p = z.object({ projectDir: z.string().min(1), message: z.string().min(1) }).parse(raw);
    return commitAndPush(p.projectDir, p.message);
  });
  ipcMain.handle('git:fetch', (_ev, dir) => fetchTeamBranches(z.string().min(1).parse(dir)));
  ipcMain.handle('git:diff', (_ev, raw) => {
    const p = z.object({ projectDir: z.string().min(1), branch: z.string().min(1) }).parse(raw);
    return getBranchDiff(p.projectDir, p.branch);
  });
  ipcMain.handle('git:checkpoint', (_ev, raw) => {
    const p = z.object({ projectDir: z.string().min(1), label: z.string().optional() }).parse(raw);
    return createSafetyCheckpoint(p.projectDir, p.label);
  });
  ipcMain.handle('git:rollback', (_ev, dir) => rollbackLastCheckpoint(z.string().min(1).parse(dir)));
  ipcMain.handle('git:merge', (_ev, raw) => {
    const p = z.object({ projectDir: z.string().min(1), branch: z.string().min(1), dryRun: z.boolean().optional() }).parse(raw);
    return mergeBranchSafe(p.projectDir, p.branch, p.dryRun);
  });

  // Agent Runner V2
  ipcMain.handle('agent:start', (_ev, rawOpts) => {
    const parsed = z
      .object({
        mode: z.enum(['claude', 'antigravity', 'antigravity-notify']),
        hubUrl: HttpUrlSchema,
        roomCode: z.string().min(3).max(32),
        token: z.string().min(6).max(256),
        agentId: SafeCliTokenSchema,
        projectDir: z.string().optional(),
        sessionId: SafeCliTokenSchema.optional(),
        model: SafeCliTokenSchema.optional(),
        effort: SafeCliTokenSchema.optional(),
        autoCheckpoint: z.boolean().optional(),
      })
      .parse(rawOpts);
    return runner!.start(parsed);
  });
  ipcMain.handle('agent:stop', () => runner!.stop());
  ipcMain.handle('agent:emergency-stop', (_ev, reason) =>
    runner!.emergencyKill(z.string().max(300).optional().parse(reason))
  );
  ipcMain.handle('agent:status', () => runner!.getStatus());

  ipcMain.handle('agent:launch-claude', (_ev, rawOpts) => {
    const parsed = z
      .object({
        projectDir: z.string().min(1),
        hubUrl: HttpUrlSchema,
        roomCode: z.string().min(3).max(32),
        token: z.string().min(6).max(256),
        agentId: SafeCliTokenSchema,
        owner: z.string().min(1).max(64),
        model: SafeCliTokenSchema.optional(),
        effort: SafeCliTokenSchema.optional(),
      })
      .parse(rawOpts);
    launchClaudeInteractiveWindow(parsed);
    return { launched: true };
  });

  ipcMain.handle('system:notify', (_ev, rawPayload) => {
    const parsed = z.object({ title: z.string().min(1).max(120), body: z.string().max(400) }).parse(rawPayload);
    showOsNotification(parsed.title, parsed.body);
  });
}

async function runSmokeTest() {
  const tempDb = path.join(app.getPath('temp'), `meshdev-smoke-${Date.now()}.sqlite`);
  const smokeHub = await startHubServer({ port: 0, host: '127.0.0.1', dbPath: tempDb, webUiDir: getWebUiDir() });
  try {
    const healthRes = await fetch(`${smokeHub.url}/health`);
    if (!healthRes.ok) throw new Error(`Health check failed: ${healthRes.status}`);
    const consoleRes = await fetch(smokeHub.url);
    if (!consoleRes.ok) throw new Error(`Browser console is missing: ${consoleRes.status}`);
    if (!fs.existsSync(getIconPath())) throw new Error('Tray icon is missing');

    const created = smokeHub.engine.createRoom({ name: 'Smoke V2 Room', mode: 'plan', turnBudget: 8 });
    const invite = encodeInviteCode({
      hubUrl: smokeHub.url,
      roomCode: created.room.code,
      token: created.secret,
      roomName: created.room.name,
    });
    const decoded = decodeInviteCode(`Check: ${invite}`);
    if (decoded.roomCode !== created.room.code) throw new Error('Invite round-trip mismatch');

    // V2 squad + plan + approve + QR + doctor check
    smokeHub.engine.joinAgent(created.room.code, {
      agentId: 'antigravity-pc1',
      name: 'Antigravity',
      runtime: 'antigravity',
      owner: 'host',
      role: 'architect',
      capabilities: ['ui'],
      model: 'gemini-4-neon',
      effort: 'high',
    });
    const plan = smokeHub.engine.startMission(created.room.code, {
      title: 'Auth Mission',
      requestBody: 'Build login and API',
    });
    smokeHub.engine.proposePlan(created.room.code, plan.id, [
      {
        id: 'S1',
        title: 'API slice',
        description: 'Backend endpoint',
        assignee: 'antigravity-pc1',
        expectedFiles: ['src/api/**'],
        blockedBy: [],
        model: 'gemini-4-neon',
        effort: 'high',
        taskId: null,
      },
    ]);
    const approved = smokeHub.engine.approvePlan(created.room.code, plan.id);
    if (approved.tasks.length !== 1) throw new Error('Expected 1 task from approved plan');

    const qrSvg = generateQrSvg(invite);
    if (!qrSvg.startsWith('<svg')) throw new Error('QR SVG generation failed');

    const doc = await runHealthDoctor({
      hubUrl: smokeHub.url,
      roomCode: created.room.code,
      token: created.secret,
      role: 'host',
    });

    const win = createWindow(false);
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Renderer load timed out')), 12000);
      win.webContents.once('did-finish-load', () => {
        clearTimeout(t);
        resolve();
      });
    });

    const bridgeOk = await win.webContents.executeJavaScript(
      'Boolean(window.meshdev && typeof window.meshdev.generateQrSvg === "function" && typeof window.meshdev.gitStatus === "function" && typeof window.meshdev.runDoctor === "function")'
    );
    if (!bridgeOk) throw new Error('window.meshdev V2 preload bridge missing');

    const originCheck = (await win.webContents.executeJavaScript(
      `(async () => { const r = await fetch(${JSON.stringify(`${smokeHub.url}/health`)}); return { origin: window.location.origin, healthOk: r.ok }; })()`
    )) as { origin: string; healthOk: boolean };
    if (originCheck.origin !== RENDERER_ORIGIN || !originCheck.healthOk) {
      throw new Error(`Unexpected renderer origin/CORS check: ${JSON.stringify(originCheck)}`);
    }

    process.stdout.write(
      JSON.stringify({
        ok: true,
        marker: 'SMOKE_TEST_OK',
        version: '2.0',
        electron: process.versions.electron,
        node: process.versions.node,
        bridgeOk,
        rendererOrigin: originCheck.origin,
        doctorChecks: doc.checks.length,
        qrBytes: qrSvg.length,
        planTasks: approved.tasks.length,
      }) + '\n'
    );
    win.destroy();
  } finally {
    await smokeHub.close();
    try {
      fs.rmSync(tempDb, { force: true });
      fs.rmSync(`${tempDb}-wal`, { force: true });
      fs.rmSync(`${tempDb}-shm`, { force: true });
    } catch {
      // ignore
    }
  }
}

if (!IS_SMOKE_TEST) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
    });
  }
}

app.whenReady().then(async () => {
  registerRendererProtocol();
  registerIpcHandlers();
  if (IS_SMOKE_TEST) {
    try {
      await runSmokeTest();
      process.exit(0);
    } catch (err) {
      console.error('SMOKE_TEST_FAILED:', err);
      process.exit(1);
    }
    return;
  }
  mainWindow = createWindow(true);
  setupTray();
});

app.on('before-quit', (event) => {
  if (hubHandle || tunnelHandle || runner?.getStatus().running) {
    isQuitting = true;
    event.preventDefault();
    void cleanup().finally(() => app.exit(0));
  }
});

// With a tray icon the window is only hidden, so this runs when there is no way left to reach the app.
app.on('window-all-closed', () => {
  if (!IS_SMOKE_TEST) app.quit();
});
