import { h, toast } from './dom.js';
import { openHelp } from './help.js';
import { setLang, t } from './i18n.js';
import { HubClient } from './hub.js';
import { openPalette } from './palette.js';
import { createRoom } from './room.js';
import { createSettings } from './settings.js';
import { getTheme, setTheme } from './shell.js';
import { createStart } from './start.js';
import { RoomStore } from './store.js';
import { errorText } from './words.js';

const api = window.meshdev;
const root = document.getElementById('app');

/** The open room: its data and its connection. They outlive the screen, which is drawn again when the language changes. */
let session = null;
let screen = null;
let settings = null;

const app = { api, prefs: null, enterRoom, leaveRoom, switchRoom, openSettings, closeSettings, languageChanged, openPalette: showPalette, openHelp: () => openHelp(api) };

/** Every screen gets its own abort signal, which removes all its listeners at once. */
function build(create, ...args) {
  const scope = new AbortController();
  const view = create({ ...app, get prefs() { return app.prefs; }, set prefs(p) { app.prefs = p; }, signal: scope.signal }, ...args);
  return { ...view, close: () => (scope.abort(), view.el.remove()) };
}

function show() {
  screen?.close();
  screen = session ? build(createRoom, session) : build(createStart);
  root.append(screen.el);
  screen.focus?.();
}

function enterRoom(open) {
  const store = new RoomStore(open);
  const hub = new HubClient(open);
  const offs = [api.onAgentState((run) => store.setRun(run)), api.onPermissionClosed(({ id }) => store.closeAsk(id))];
  session = { store, hub, offs };
  api.listAgents().then((runs) => runs.forEach((run) => store.setRun(run)));
  api.pendingPermissions().then((asks) => asks.forEach((ask) => store.addAsk(ask)));
  show();
  hub.connect(
    (event) => store.apply(event),
    (state) => store.setConnection(state)
  );
}

function endSession() {
  session?.hub.close();
  for (const off of session?.offs ?? []) off();
  session = null;
}

async function leaveRoom() {
  endSession();
  show();
  await api.leaveRoom().catch((err) => toast(errorText(err), 'bad'));
}

let switching = false;
/** The room on screen stays until the other one is open, so a room that cannot open costs nothing. */
async function switchRoom(roomCode) {
  if (switching || session?.store.open.roomCode === roomCode) return;
  switching = true;
  toast(t('start.opening'));
  try {
    const open = await api.openRoom(roomCode);
    if (settings) closeSettings();
    endSession();
    enterRoom(open);
  } catch (err) {
    toast(errorText(err), 'bad');
  } finally {
    switching = false;
  }
}

async function showPalette() {
  const rooms = await api.listRooms().catch(() => []);
  const here = session?.store.open.roomCode;
  const inRoom = settings ? {} : (screen.palette?.() ?? {});
  openPalette({
    groups: [
      ...(inRoom.groups ?? []),
      { title: t('palette.rooms'), items: rooms.filter((r) => r.roomCode !== here).map((r) => ({ iconName: 'chat', label: r.roomName, note: h('bdi', { class: 'mono', dir: 'ltr' }, r.projectDir), run: () => switchRoom(r.roomCode) })) },
      {
        title: t('palette.app'),
        items: [
          { iconName: 'settings', label: t('settings.title'), keys: 'Ctrl ,', run: openSettings },
          { iconName: 'help', label: t('help.title'), keys: 'F1', run: () => openHelp(api) },
        ],
      },
    ],
    search: inRoom.search,
  });
}

// By the place of the key, so the shortcuts also work while the keyboard is on Arabic.
const KEYS = {
  KeyK: showPalette,
  KeyF: showPalette,
  Comma: () => (settings ? closeSettings() : openSettings()),
};
window.addEventListener('keydown', (e) => {
  if (e.key === 'F1') {
    e.preventDefault();
    return openHelp(api);
  }
  if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return;
  const run = KEYS[e.code] ?? (settings ? null : screen?.keys?.[e.code]);
  if (!run) return;
  e.preventDefault();
  if (!e.repeat && !document.querySelector('dialog[open]')) run();
});
// A file dropped beside its target must not replace the page.
for (const type of ['dragover', 'drop']) window.addEventListener(type, (e) => e.preventDefault());

function openSettings() {
  settings?.close();
  settings = build(createSettings, session);
  screen.el.hidden = true;
  root.append(settings.el);
  settings.focus();
}

function closeSettings() {
  settings.close();
  settings = null;
  screen.el.hidden = false;
  screen.focus?.();
}

function languageChanged() {
  setLang(app.prefs.lang);
  show();
  openSettings();
}

window.addEventListener('unhandledrejection', (e) => toast(errorText(e.reason), 'bad'));
setTheme(getTheme());
app.prefs = await api.getPrefs();
setLang(app.prefs.lang);
api.onOpenRoom(({ roomCode }) => switchRoom(roomCode));
show();
