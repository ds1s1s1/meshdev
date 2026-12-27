import { avatar, button, confirmDialog, h, icon, iconButton, spinner, toast } from './dom.js';
import { formatAgo, t } from './i18n.js';
import { RUNTIMES } from './models.js';
import { titlebar } from './shell.js';
import { install } from './tracking.js';
import { errorText } from './words.js';

/** Kept while the user changes the language or visits the settings. */
const form = { mode: 'new', projectDir: '', invite: '', chosen: null };

const folderName = (dir) => dir.split(/[/\\]/).filter(Boolean).pop() ?? dir;

export function createStart(app) {
  const { api, signal } = app;
  let tools = null;
  let busy = false;

  const problem = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const progress = h('p', { class: 'progress', role: 'status', hidden: true });
  const fail = (text, el) => {
    problem.textContent = text;
    problem.hidden = false;
    el?.focus();
  };

  // --- New room or a friend's room ---

  const modes = ['new', 'join'].map((mode) => h('button', { type: 'button', role: 'radio', onclick: () => setMode(mode), 'data-mode': mode }, t(`start.${mode}`)));
  const modeSwitch = h(
    'div',
    {
      class: 'tabs',
      role: 'radiogroup',
      'aria-label': t('start.kind'),
      onkeydown: (e) => {
        if (!e.key.startsWith('Arrow')) return;
        e.preventDefault();
        setMode(form.mode === 'new' ? 'join' : 'new');
        modes.find((b) => b.dataset.mode === form.mode).focus();
      },
    },
    modes
  );
  const invite = h('textarea', { id: 'invite', rows: 3, class: 'mono', dir: 'ltr', spellcheck: 'false', placeholder: t('start.inviteHint'), value: form.invite, oninput: () => ((form.invite = invite.value), (problem.hidden = true)) });
  const inviteField = h('div', { class: 'field' }, h('label', { for: 'invite' }, t('start.invite')), invite);

  // --- Folder ---

  const folder = h('button', { type: 'button', class: 'folder', onclick: pickFolder });
  const folderLabel = h('span', { class: 'label', id: 'folder-label' });
  folder.setAttribute('aria-describedby', 'folder-label');

  async function pickFolder() {
    const dir = await api.pickFolder();
    if (!dir) return;
    form.projectDir = dir;
    problem.hidden = true;
    drawFolder();
  }

  function drawFolder() {
    const dir = form.projectDir;
    folder.classList.toggle('chosen', Boolean(dir));
    folder.replaceChildren(
      icon('folder', 22),
      h('span', { class: 'folder-text' }, dir ? [h('strong', {}, h('bdi', {}, folderName(dir))), h('span', { class: 'mono muted', dir: 'ltr' }, dir)] : h('strong', {}, t('start.pick'))),
      h('span', { class: 'folder-action' }, t(dir ? 'start.change' : 'start.browse'))
    );
  }

  // --- Agents on this PC ---

  const cards = h('div', { class: 'agent-cards' });

  function agentCard(runtime, info) {
    const tool = tools?.[info.tool];
    const box = h('input', {
      type: 'checkbox',
      checked: Boolean(tool?.installed && form.chosen?.has(runtime)),
      disabled: !tool?.installed,
      onchange: () => (box.checked ? form.chosen.add(runtime) : form.chosen.delete(runtime)),
    });
    let state;
    if (!tool) state = h('span', { class: 'tool-state' }, spinner(), t('tool.looking'));
    else if (!tool.installed) state = h('span', { class: 'tool-state' }, t('tool.missing'));
    else if (tool.signedIn === false) state = h('span', { class: 'tool-state wait' }, t('tool.signIn'));
    else state = h('span', { class: 'tool-state ok' }, h('span', {}, t('tool.ready')), tool.version && h('bdi', { class: 'muted' }, tool.version.replace(/^\D*(\d[\w.]*).*$/, '$1')));

    const signIn = button(t('tool.signInDo'), {
      kind: 'small',
      onclick: async () => {
        signIn.disabled = true;
        const res = await api.signIn(runtime).catch((err) => ({ ok: false, message: errorText(err) }));
        toast(res.message, res.ok ? '' : 'bad');
        signIn.disabled = false;
      },
    });
    return h(
      'div',
      { class: `agent-card${tool && !tool.installed ? ' missing' : ''}` },
      h('label', {}, avatar({ name: info.name, runtime, color: info.color }, 40), h('span', { class: 'agent-card-text' }, h('strong', {}, info.name), state), box),
      tool && !tool.installed && h('div', { class: 'row' }, button(t('tool.get'), { kind: 'small primary', iconName: 'down', onclick: () => install(api, info.tool, info.install).catch((err) => toast(errorText(err), 'bad')) }), button(t('tool.again'), { kind: 'small quiet', iconName: 'refresh', onclick: () => loadTools(true) })),
      tool?.installed && tool.signedIn === false && h('div', { class: 'row' }, signIn)
    );
  }

  const drawCards = () => cards.replaceChildren(...Object.entries(RUNTIMES).map(([runtime, info]) => agentCard(runtime, info)));

  async function loadTools(refresh = false, chooseAll = refresh) {
    tools = null;
    drawCards();
    try {
      tools = await api.getTools(refresh);
    } catch (err) {
      fail(errorText(err));
      return;
    }
    const installed = Object.keys(RUNTIMES).filter((r) => tools[RUNTIMES[r].tool].installed);
    if (!form.chosen || chooseAll) form.chosen = new Set(installed);
    drawCards();
  }

  // --- Name and start ---

  const name = h('input', { id: 'owner', type: 'text', maxlength: 40, dir: 'auto', placeholder: ' ', autocomplete: 'off', value: app.prefs.ownerName });
  const nameField = h('div', { class: 'field', hidden: Boolean(app.prefs.ownerName) }, h('label', { for: 'owner' }, t('start.name')), name, h('p', { class: 'hint' }, t('start.nameHint')));
  const go = h('button', { type: 'submit', class: 'btn primary big' });

  function setMode(mode) {
    form.mode = mode;
    for (const b of modes) {
      b.setAttribute('aria-checked', String(b.dataset.mode === mode));
      b.tabIndex = b.dataset.mode === mode ? 0 : -1;
    }
    inviteField.hidden = mode !== 'join';
    folderLabel.textContent = t(mode === 'join' ? 'start.folderJoin' : 'start.folder');
    go.textContent = t(mode === 'join' ? 'start.goJoin' : 'start.go');
    problem.hidden = true;
  }

  /** The words that say what is happening stay readable. */
  function freeze(on) {
    for (const part of page.children) part.inert = on && !part.contains(progress);
  }

  async function openWith(work, words) {
    if (busy) return;
    busy = true;
    el.classList.add('busy');
    freeze(true);
    problem.hidden = true;
    progress.hidden = false;
    progress.replaceChildren(spinner(), t(words));
    const slow = setTimeout(() => progress.replaceChildren(spinner(), t('start.slow')), 8000);
    try {
      app.enterRoom(await work());
    } catch (err) {
      freeze(false);
      fail(errorText(err));
    } finally {
      clearTimeout(slow);
      progress.hidden = true;
      busy = false;
      el.classList.remove('busy');
    }
  }

  async function submit(e) {
    e.preventDefault();
    const ownerName = name.value.trim();
    const agents = [...(form.chosen ?? [])].filter((r) => tools?.[RUNTIMES[r].tool].installed).map((runtime) => ({ runtime }));
    if (form.mode === 'join' && !form.invite.trim()) return fail(t('start.needInvite'), invite);
    if (!form.projectDir) return fail(t('start.needFolder'), folder);
    if (agents.length === 0) return fail(t('start.needAgent'));
    if (!ownerName) return fail(t('start.needName'), name);
    if (ownerName !== app.prefs.ownerName) app.prefs = await api.savePrefs({ ownerName });
    const { projectDir } = form;
    const work =
      form.mode === 'join'
        ? () => api.joinRoom({ invite: form.invite.trim(), projectDir, ownerName, agents })
        : () => api.createRoom({ projectDir, ownerName, agents });
    await openWith(work, form.mode === 'join' ? 'start.joining' : 'start.making');
  }

  // --- Recent rooms ---

  const recent = h('aside', { class: 'recent', 'aria-label': t('recent.title') });

  async function loadRecent() {
    let rooms = [];
    try {
      rooms = await api.listRooms();
    } catch (err) {
      fail(errorText(err));
    }
    if (rooms.length === 0) return recent.replaceChildren(example());
    recent.replaceChildren(
      h('h2', {}, t('recent.title')),
      h(
        'ul',
        {},
        rooms.map((room) =>
          h(
            'li',
            {},
            h(
              'button',
              { type: 'button', class: 'recent-room', onclick: () => openWith(() => api.openRoom(room.roomCode), 'start.opening') },
              h('span', { class: 'recent-text' }, h('strong', { dir: 'auto' }, room.roomName), h('span', { class: 'muted' }, h('bdi', { dir: 'ltr' }, folderName(room.projectDir)), ' · ', formatAgo(room.lastOpenedAt))),
              h('span', { class: 'faces' }, room.agents.slice(0, 3).map((a) => avatar({ name: a.name, runtime: a.runtime, color: RUNTIMES[a.runtime].color }, 24)))
            ),
            iconButton('close', t('recent.forget', { name: room.roomName }), async () => {
              if (!(await confirmDialog({ title: t('recent.forgetTitle', { name: room.roomName }), text: t(room.isHost ? 'recent.forgetHost' : 'recent.forgetText'), yes: t('recent.forgetYes'), no: t('cancel'), danger: true }))) return;
              await api.forgetRoom(room.roomCode).catch((err) => toast(errorText(err), 'bad'));
              void loadRecent();
            })
          )
        )
      )
    );
  }

  const el = h(
    'div',
    { class: 'view start' },
    titlebar({ api, signal, start: h('span', { class: 'app-name' }, 'MeshDev'), end: [iconButton('help', t('help.title'), () => app.openHelp()), iconButton('settings', t('settings.title'), () => app.openSettings())] })
  );
  const page = h(
    'main',
    { class: 'start-page' },
    h(
      'form',
      { class: 'start-form', onsubmit: submit, novalidate: true },
      h('h1', {}, t('start.title')),
      h('p', { class: 'lead-text' }, t('start.text')),
      modeSwitch,
      inviteField,
      h('div', { class: 'field' }, folderLabel, folder),
      h('div', { class: 'field' }, h('span', { class: 'label' }, t('start.agents')), cards),
      nameField,
      go
    ),
    recent,
    h('div', { class: 'start-status' }, problem, progress)
  );
  el.append(h('div', { class: 'start-scroll' }, page));

  // A folder dropped from Explorer is quicker than looking for it in a dialog.
  el.addEventListener('drop', (e) => {
    const entry = e.dataTransfer?.items[0]?.webkitGetAsEntry();
    if (busy || !entry) return;
    if (!entry.isDirectory) return fail(t('start.dropFolder'));
    form.projectDir = api.pathOf(e.dataTransfer.files[0]);
    problem.hidden = true;
    drawFolder();
  });
  signal.addEventListener('abort', api.onToolsChanged(() => loadTools(false, true)));

  setMode(form.mode);
  drawFolder();
  void loadTools();
  void loadRecent();
  return { el, palette: () => ({ groups: [{ title: t('palette.actions'), items: [{ iconName: 'folder', label: t('start.pick'), run: pickFolder }, { iconName: 'invite', label: t('start.join'), run: () => (setMode('join'), invite.focus()) }] }] }) };
}

/** Shown before the first room: a short made-up chat says faster than a paragraph what the app is. */
function example() {
  const line = (runtime, who, text, cls = '') =>
    h('div', { class: `entry ${cls}`, vars: { '--agent': RUNTIMES[runtime].color } }, avatar({ name: RUNTIMES[runtime].name, runtime, color: RUNTIMES[runtime].color }, cls === 'side' ? 22 : 30), h('div', { class: 'entry-head' }, who), h('div', { class: 'entry-body' }, text));
  return h(
    'figure',
    { class: 'example' },
    h('figcaption', {}, t('example.title')),
    h('div', { class: 'entry mine' }, h('div', { class: 'bubble' }, t('example.ask'))),
    line('claude-code', h('bdi', { class: 'who' }, 'Claude'), t('example.split')),
    line('antigravity', h('bdi', { class: 'who' }, 'Antigravity'), t('example.side'), 'side'),
    line('claude-code', h('bdi', { class: 'who' }, 'Claude'), t('example.done'))
  );
}
