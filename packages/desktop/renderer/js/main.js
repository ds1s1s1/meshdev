import { toast } from './dom.js';
import { setLang } from './i18n.js';
import { HubClient } from './hub.js';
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

const app = { api, prefs: null, enterRoom, leaveRoom, openSettings, closeSettings, languageChanged };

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

async function leaveRoom() {
  session.hub.close();
  for (const off of session.offs) off();
  session = null;
  show();
  await api.leaveRoom().catch((err) => toast(errorText(err), 'bad'));
}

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
show();
