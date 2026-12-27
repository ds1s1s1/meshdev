import fs from 'node:fs';
import path from 'node:path';
import { AgentRoleSchema, SafeCliTokenSchema } from '@meshdev/protocol';
import { app as electronApp, BrowserWindow, dialog, ipcMain, net, Notification, shell } from 'electron';
import { z } from 'zod';
import { requireFolder } from './agents.js';
import { attachFile } from './attachments.js';
import type { MeshApi, Prefs } from './api.js';
import {
  commitAndPush,
  fetchTeamBranches,
  getBranchDiff,
  getGitStatus,
  getWorkingDiff,
  initRepo,
  listSnapshots,
  mergeBranch,
  restoreSnapshot,
} from './git-ops.js';
import type { Call, Emit } from './ipc.js';
import { say, setLang, UserError } from './messages.js';
import type { Rooms } from './rooms.js';
import type { Store } from './store.js';
import { CLI_OF, findTool, getTools, openInstaller, openSignIn } from './tools.js';
import { newestRelease } from './update.js';

const None = z.tuple([]);
const Folder = z.string().max(1000).transform(requireFolder);
const FolderText = z.string().max(1000);
const AgentId = SafeCliTokenSchema;
const RoomCode = z.string().min(3).max(32);
const RuntimeName = z.enum(['claude-code', 'antigravity']);
const Name = z.string().trim().min(1).max(64);
const Owner = z.string().trim().max(64);
/** Empty means the CLI's own default. */
const CliOption = z.union([z.literal(''), SafeCliTokenSchema]);
const AccessLevel = z.enum(['read', 'edit', 'full']);
const Branch = z
  .string()
  .trim()
  .max(200)
  .refine((b) => /^[^\s~^:?*[\\]+$/.test(b) && !b.startsWith('-') && !b.includes('..') && !b.includes('@{'));
const SnapshotId = z.string().regex(/^\d{13,16}$/);

// The interface sends back a whole LocalAgent to start it again, so extra fields are dropped and not refused.
const NewAgentInput = z.object({
  runtime: RuntimeName,
  agentId: AgentId.optional(),
  name: Name.optional(),
  role: AgentRoleSchema.optional(),
  model: CliOption.optional(),
  effort: CliOption.optional(),
  access: AccessLevel.optional(),
  projectDir: FolderText.optional(),
});

type Handlers = { [K in Call]: [z.ZodType<Parameters<MeshApi[K]>>, MeshApi[K]] };

export interface AppWindow {
  get(): BrowserWindow | null;
  show(): void;
  close(): void;
  icon: string | undefined;
  /** The only page that may use these handlers. */
  origin: string;
  emit: Emit;
}

export function registerHandlers(app: AppWindow, store: Store, rooms: Rooms): void {
  const { agents } = rooms;

  const prefs = (): Prefs => ({ lang: store.data.lang, ownerName: store.data.ownerName, muted: store.data.muted });

  const handlers: Handlers = {
    minimize: [None, async () => app.get()?.minimize()],
    maximize: [
      None,
      async () => {
        const win = app.get();
        if (win?.isMaximized()) win.unmaximize();
        else win?.maximize();
      },
    ],
    close: [None, async () => app.close()],
    isMaximized: [None, async () => app.get()?.isMaximized() ?? false],

    getPrefs: [None, async () => prefs()],
    savePrefs: [
      z.tuple([z.object({ lang: z.enum(['ar', 'en']), ownerName: Owner, muted: z.boolean() }).partial()]),
      async (patch) => {
        Object.assign(store.data, patch);
        store.save();
        setLang(store.data.lang);
        return prefs();
      },
    ],
    getTools: [z.tuple([z.boolean().optional()]), (refresh) => getTools(refresh)],
    pickFolder: [
      None,
      async () => {
        const options: Electron.OpenDialogOptions = {
          title: say('اختر مجلد المشروع', 'Choose the project folder'),
          properties: ['openDirectory', 'createDirectory'],
        };
        const win = app.get();
        const picked = await (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options));
        return picked.filePaths[0] ?? null;
      },
    ],

    installTool: [
      z.tuple([z.enum(['claude', 'agy', 'git', 'cloudflared'])]),
      async (tool) => {
        const opened = openInstaller(tool, () => {
          void getTools(true).then(() => app.emit('toolsChanged', undefined));
        });
        return opened
          ? { ok: true, message: say('انفتحت نافذة التثبيت. إذا خلصت تتسكر وحدها ونكمّل من هنا.', 'The install window is open. It closes by itself when it is done, and this page continues.') }
          : { ok: false, message: say('مدير الحزم winget مو موجود على جهازك، ففتحنا لك صفحة التحميل.', 'The winget package manager is not on this PC, so the download page was opened.') };
      },
    ],
    appVersion: [None, async () => electronApp.getVersion()],
    checkUpdate: [None, () => newestRelease(electronApp.getVersion(), (url, init) => net.fetch(url, init))],

    listRooms: [None, async () => rooms.list()],
    createRoom: [
      z.tuple([
        z.object({ projectDir: FolderText, roomName: z.string().max(120).optional(), ownerName: Owner, agents: z.array(NewAgentInput).max(8) }),
      ]),
      (opts) => rooms.create(opts),
    ],
    joinRoom: [
      z.tuple([z.object({ invite: z.string().max(8000), projectDir: FolderText, ownerName: Owner, agents: z.array(NewAgentInput).max(8) })]),
      (opts) => rooms.join(opts),
    ],
    openRoom: [z.tuple([RoomCode]), (code) => rooms.open(code)],
    leaveRoom: [None, () => rooms.leave()],
    forgetRoom: [z.tuple([RoomCode]), (code) => rooms.forget(code)],

    startAgent: [z.tuple([NewAgentInput]), (agent) => agents.start(agent)],
    stopAgent: [z.tuple([AgentId]), (id) => agents.stop(id)],
    interruptAgent: [z.tuple([AgentId]), (id) => agents.interrupt(id)],
    removeAgent: [z.tuple([AgentId]), (id) => agents.remove(id)],
    updateAgent: [
      z.tuple([
        AgentId,
        z.object({ name: Name, role: AgentRoleSchema, model: CliOption, effort: CliOption, access: AccessLevel }).partial(),
      ]),
      (id, patch) => agents.update(id, patch),
    ],
    listAgents: [None, async () => agents.list()],
    signIn: [
      z.tuple([RuntimeName]),
      async (runtime) => {
        const command = findTool(CLI_OF[runtime]);
        if (!command) return { ok: false, message: say('البرنامج غير مثبت على هذا الجهاز.', 'It is not installed on this PC.') };
        openSignIn(runtime, command, () => {
          void getTools(true);
          agents.afterSignIn(runtime);
        });
        return { ok: true, message: say('انفتحت نافذة تسجيل الدخول. إذا خلصت سكّرها، والوكيل يشتغل وحده.', 'The sign-in window is open. Close it when you are done and the agent starts by itself.') };
      },
    ],
    pendingPermissions: [None, async () => agents.permissions()],
    answerPermission: [
      z.tuple([z.string().max(200), z.enum(['allow', 'always', 'deny'])]),
      async (id, decision) => agents.answer(id, decision),
    ],

    getInvite: [None, () => rooms.invite()],
    renewInvite: [None, () => rooms.renewInvite()],
    startTunnel: [None, () => rooms.startTunnel()],
    stopTunnel: [None, async () => rooms.stopTunnel()],

    attachFile: [
      z.tuple([z.object({ name: z.string().min(1).max(300), path: z.string().max(1000).optional(), data: z.instanceof(Uint8Array).optional() })]),
      (file) => attachFile(rooms.projectDir(), file),
    ],

    gitStatus: [z.tuple([Folder]), getGitStatus],
    gitInit: [z.tuple([Folder]), initRepo],
    gitWorkingDiff: [z.tuple([Folder]), getWorkingDiff],
    gitDiff: [z.tuple([Folder, Branch]), getBranchDiff],
    gitCommitPush: [z.tuple([Folder, z.string().trim().min(1).max(4000)]), commitAndPush],
    gitFetch: [z.tuple([Folder]), fetchTeamBranches],
    gitMerge: [z.tuple([Folder, Branch, z.boolean().optional()]), mergeBranch],
    gitSnapshots: [z.tuple([Folder]), listSnapshots],
    gitRestore: [z.tuple([Folder, SnapshotId]), restoreSnapshot],

    runDoctor: [None, () => rooms.doctor()],
    connectEditor: [z.tuple([RuntimeName]), (runtime) => rooms.connectEditor(runtime)],
    saveReportFile: [
      z.tuple([z.object({ defaultName: z.string().max(200), content: z.string().max(5 * 1024 * 1024), format: z.enum(['md', 'html']) })]),
      async ({ defaultName, content, format }) => {
        const name = path.basename(defaultName).replace(/[<>:"/\\|?*]+/g, '_') || `meshdev.${format}`;
        const options: Electron.SaveDialogOptions = { defaultPath: name, filters: [{ name: format.toUpperCase(), extensions: [format] }] };
        const win = app.get();
        const { filePath } = await (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options));
        if (!filePath) return { ok: false, message: say('ما انحفظ شي.', 'Nothing was saved.') };
        await fs.promises.writeFile(filePath, content, 'utf8');
        return { ok: true, message: say(`انحفظ في ${filePath}`, `Saved to ${filePath}`) };
      },
    ],
    openFolder: [
      z.tuple([Folder]),
      async (dir) => {
        const error = await shell.openPath(dir);
        if (error) throw new UserError(error);
      },
    ],
    openExternal: [
      z.tuple([z.string().max(2000)]),
      async (raw) => {
        const url = URL.parse(raw);
        const hub = await rooms.hubUrl();
        if (!url || (url.protocol !== 'https:' && url.origin !== hub)) {
          throw new UserError(say('هذا الرابط مو آمن، فما ينفتح من هنا.', 'This link is not secure, so it is not opened from here.'));
        }
        await shell.openExternal(url.href);
      },
    ],
    notify: [
      z.tuple([z.object({ title: z.string().max(200), body: z.string().max(1000) })]),
      async ({ title, body }) => {
        if (store.data.muted || !Notification.isSupported()) return;
        const note = new Notification({ title, body, icon: app.icon });
        note.on('click', () => app.show());
        note.show();
      },
    ],
  };

  for (const [name, [input, run]] of Object.entries(handlers)) {
    ipcMain.handle(name, async (event, ...args) => {
      if (event.senderFrame?.origin !== app.origin) throw new Error('Forbidden');
      try {
        return await (run as (...a: unknown[]) => Promise<unknown>)(...input.parse(args));
      } catch (err) {
        if (err instanceof UserError) throw err;
        console.error(`[meshdev] ${name}:`, err);
        if (err instanceof z.ZodError) throw new Error(say('في خانة مكتوبة بشكل غلط. راجعها وجرّب.', 'One of the fields is not valid. Check it and try again.'));
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(say(`صار خطأ غير متوقع: ${detail}`, `Something went wrong: ${detail}`));
      }
    });
  }
}
