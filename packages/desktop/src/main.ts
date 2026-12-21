import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, shell, Tray } from 'electron';
import { z } from 'zod';
import { startHubServer, type HubHandle } from '../../hub/src/server.js';
import { decodeInviteCode, encodeInviteCode, RoomModeSchema } from '@meshdev/protocol';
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

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let hubHandle: HubHandle | null = null;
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

function getBridgesDir(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'bridges');
  }
  return path.join(__dirname, '..', 'resources', 'bridges');
}

function getRendererPath(): string {
  return path.join(__dirname, '..', 'renderer', 'index.html');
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
  const win = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 1020,
    minHeight: 680,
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
    if (!url.startsWith('file://')) {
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

  void win.loadFile(getRendererPath());
  return win;
}

function setupTray() {
  const iconFile = getIconPath();
  if (!fs.existsSync(iconFile)) return;
  try {
    tray = new Tray(iconFile);
    tray.setToolTip('MeshDev V2 — Antigravity × Claude Squad');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        {
          label: 'إظهار MeshDev',
          click: () => {
            mainWindow?.show();
            mainWindow?.focus();
          },
        },
        { type: 'separator' },
        {
          label: 'إغلاق نهائي',
          click: () => {
            isQuitting = true;
            app.quit();
          },
        },
      ])
    );
    tray.on('double-click', () => {
      mainWindow?.show();
      mainWindow?.focus();
    });
  } catch {
    tray = null;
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
    isQuitting = true;
    mainWindow?.close();
    app.quit();
  });
  ipcMain.handle('window:is-maximized', () => mainWindow?.isMaximized() ?? false);

  ipcMain.handle('config:get', () => loadConfig());
  ipcMain.handle('config:save', (_ev, rawPatch) => {
    const schema = z.object({
      role: z.enum(['host', 'guest']).nullable().optional(),
      lang: z.enum(['ar', 'en']).optional(),
      hubUrl: z.string().max(300).optional(),
      roomCode: z.string().max(32).optional(),
      token: z.string().max(256).optional(),
      roomName: z.string().max(120).optional(),
      projectDir: z.string().max(500).optional(),
      displayName: z.string().max(64).optional(),
      agentId: z.string().max(64).optional(),
      squadRole: z.string().max(32).optional(),
      model: z.string().max(64).optional(),
      effort: z.string().max(24).optional(),
      port: z.number().int().min(1024).max(65535).optional(),
      advancedMode: z.boolean().optional(),
      muted: z.boolean().optional(),
      autoCheckpoint: z.boolean().optional(),
      savedRooms: z
        .array(
          z.object({
            hubUrl: z.string(),
            roomCode: z.string(),
            token: z.string(),
            roomName: z.string(),
            role: z.enum(['host', 'guest']),
          })
        )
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

    if (hubHandle) {
      return {
        running: true,
        port: hubHandle.port,
        host: hubHandle.host,
        url: hubHandle.url,
        tunnelUrl: tunnelHandle?.getUrl() ?? null,
      };
    }
    const dbPath = path.join(app.getPath('userData'), 'data', 'meshdev.sqlite');
    hubHandle = await startHubServer({
      port: parsed.port ?? 3847,
      host: parsed.bindAll === false ? '127.0.0.1' : '0.0.0.0',
      dbPath,
    });
    return {
      running: true,
      port: hubHandle.port,
      host: hubHandle.host,
      url: hubHandle.url,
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

    if (!hubHandle) {
      const dbPath = path.join(app.getPath('userData'), 'data', 'meshdev.sqlite');
      hubHandle = await startHubServer({ port: 3847, host: '0.0.0.0', dbPath });
    }
    const created = hubHandle.engine.createRoom(parsed);
    return { ...created, hubUrl: hubHandle.url, port: hubHandle.port };
  });

  ipcMain.handle('invite:encode', (_ev, rawPayload) => {
    const schema = z.object({
      hubUrl: z.string().url(),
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
        hubUrl: z.string().min(1),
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
    if (!fs.existsSync(dir)) throw new Error('Folder does not exist');
    return shell.openPath(dir);
  });

  ipcMain.handle('report:save', async (_ev, rawOpts) => {
    const parsed = z
      .object({
        defaultName: z.string().min(1).max(120),
        content: z.string(),
        format: z.enum(['md', 'html']),
      })
      .parse(rawOpts);
    const res = await dialog.showSaveDialog(mainWindow ?? undefined!, {
      title: 'حفظ تقرير الجلسة',
      defaultPath: parsed.defaultName,
      filters: [{ name: parsed.format.toUpperCase(), extensions: [parsed.format] }],
    });
    if (res.canceled || !res.filePath) return { saved: false };
    fs.writeFileSync(res.filePath, parsed.content, 'utf8');
    return { saved: true, path: res.filePath };
  });

  ipcMain.handle('dialog:pick-folder', async () => {
    const result = await dialog.showOpenDialog(mainWindow ?? undefined!, {
      title: 'اختر مجلد المشروع',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('setup:claude', async (_ev, rawOpts) => {
    const parsed = z
      .object({
        projectDir: z.string().min(1),
        hubUrl: z.string().url(),
        roomCode: z.string().min(3).max(32),
        token: z.string().min(6).max(256),
        agentId: z.string().min(1).max(64).default('claude-pc2'),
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
        hubUrl: z.string().url(),
        roomCode: z.string().min(3).max(32),
        token: z.string().min(6).max(256),
        agentId: z.string().min(1).max(64).default('antigravity-pc1'),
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
        hubUrl: z.string().url(),
        roomCode: z.string().min(3).max(32),
        token: z.string().min(6).max(256),
        agentId: z.string().min(1).max(64),
        projectDir: z.string().optional(),
        sessionId: z.string().optional(),
        model: z.string().max(64).optional(),
        effort: z.string().max(24).optional(),
        autoCheckpoint: z.boolean().optional(),
      })
      .parse(rawOpts);
    return runner!.start(parsed);
  });
  ipcMain.handle('agent:stop', () => runner!.stop());
  ipcMain.handle('agent:emergency-stop', (_ev, reason) => runner!.emergencyKill(reason));
  ipcMain.handle('agent:status', () => runner!.getStatus());

  ipcMain.handle('agent:launch-claude', (_ev, rawOpts) => {
    const parsed = z
      .object({
        projectDir: z.string().min(1),
        hubUrl: z.string().url(),
        roomCode: z.string().min(3).max(32),
        token: z.string().min(6).max(256),
        agentId: z.string().min(1).max(64),
        owner: z.string().min(1).max(64),
        model: z.string().max(64).optional(),
        effort: z.string().max(24).optional(),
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
  const smokeHub = await startHubServer({ port: 0, host: '127.0.0.1', dbPath: tempDb });
  try {
    const healthRes = await fetch(`${smokeHub.url}/health`);
    if (!healthRes.ok) throw new Error(`Health check failed: ${healthRes.status}`);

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

    console.log(
      JSON.stringify({
        ok: true,
        marker: 'SMOKE_TEST_OK',
        version: '2.0',
        electron: process.versions.electron,
        node: process.versions.node,
        bridgeOk,
        doctorChecks: doc.checks.length,
        qrBytes: qrSvg.length,
        planTasks: approved.tasks.length,
      })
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

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && isQuitting) app.quit();
});
