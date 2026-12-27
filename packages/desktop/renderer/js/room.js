import { button, h, icon, iconButton, openDialog, toast } from './dom.js';
import { createChat, isMine } from './chat.js';
import { createComposer } from './composer.js';
import { createDiffPage } from './diff.js';
import { t } from './i18n.js';
import { openInvite } from './invite.js';
import { keyHint } from './palette.js';
import { createPeople, openAddAgent } from './people.js';
import { createPinned } from './pinned.js';
import { titlebar } from './shell.js';
import { playTone } from './sound.js';
import { readTracking } from './tracking.js';
import { createWork } from './work.js';
import { errorText } from './words.js';

const NARROW = '(max-width: 1119px)';

export function createRoom(app, session) {
  const { api, signal } = app;
  const { store, hub } = session;
  const narrow = matchMedia(NARROW);
  let diff = null;

  const ctx = {
    app,
    api,
    store,
    hub,
    signal,
    openInvite: () => openInvite(ctx),
    openDiff,
    toggleWork,
    resume: (btn) => run(btn, () => hub.post('/resume')),
  };

  async function run(btn, work) {
    btn.disabled = true;
    try {
      await work();
    } catch (err) {
      toast(errorText(err), 'bad');
    }
    btn.disabled = false;
  }

  // --- Top bar ---

  const roomName = h('bdi', {});
  const menu = h('button', { type: 'button', class: 'room-menu', 'aria-haspopup': 'menu', onclick: openMenu }, roomName, icon('chevron', 16));
  const problem = h('div', { class: 'connection', role: 'status', hidden: true });
  const stop = button('', { onclick: stopOrResume });
  const workBtn = iconButton('panel', t('work.toggle'), () => toggleWork(!el.classList.contains('with-work')));
  const bar = titlebar({
    api,
    signal,
    start: menu,
    middle: [h('button', { type: 'button', class: 'search-btn', onclick: () => app.openPalette() }, icon('search', 16), h('span', {}, t('palette.open')), keyHint('Ctrl K')), problem],
    end: [stop, workBtn, iconButton('help', t('help.title'), () => app.openHelp()), iconButton('settings', t('settings.title'), () => app.openSettings())],
  });

  /** The host stops the whole room. A guest can only stop the agents on this PC. */
  function stopOrResume() {
    if (store.stopped && store.isHost) return ctx.resume(stop);
    return run(stop, async () => {
      const own = [...store.locals.keys()].map((id) => api.interruptAgent(id).catch(() => {}));
      if (store.isHost) await hub.post('/emergency-stop', { reason: `Stopped by ${store.open.ownerName}` });
      await Promise.all(own);
      if (!store.isHost) toast(t('stop.mineDone'));
    });
  }

  function drawBar() {
    const { room } = store;
    roomName.textContent = room?.name ?? store.open.roomName;
    const resume = store.stopped && store.isHost;
    stop.className = `btn ${resume ? 'primary' : 'stop'}`;
    stop.replaceChildren(icon(resume ? 'play' : 'stop', 16), h('span', {}, t(resume ? 'continue' : store.isHost ? 'stop.all' : 'stop.mine')));
    el.classList.toggle('is-stopped', store.stopped);
  }

  let lostTimer = 0;
  function drawConnection() {
    clearTimeout(lostTimer);
    // A break shorter than this heals by itself and is not worth worrying anyone.
    const { connection } = store;
    const show = () => {
      problem.replaceChildren(connection === 'refused' ? icon('warn', 16) : h('span', { class: 'spinner', 'aria-hidden': 'true' }), t(`connection.${connection}`));
      problem.hidden = false;
    };
    problem.hidden = true;
    if (connection === 'refused') show();
    else if (connection === 'lost') lostTimer = setTimeout(show, 1500);
  }

  function rename() {
    const name = h('input', { type: 'text', dir: 'auto', maxlength: 120, 'aria-label': t('menu.renameLabel'), value: store.room.name });
    const save = button(t('save'), {
      kind: 'primary',
      onclick: () =>
        run(save, async () => {
          if (!name.value.trim()) return name.focus();
          const { room } = await hub.post('/settings', { name: name.value.trim() });
          store.apply({ type: 'room.updated', payload: room });
          close();
        }),
    });
    name.addEventListener('keydown', (e) => e.key === 'Enter' && !e.isComposing && save.click());
    const { close } = openDialog({ title: t('menu.rename'), closeLabel: t('close'), body: name, actions: [save] });
    name.select();
  }

  async function openMenu() {
    const others = (await api.listRooms().catch(() => [])).filter((r) => r.roomCode !== store.open.roomCode).slice(0, 5);
    const item = (label, iconName, onclick) =>
      h(
        'button',
        {
          type: 'button',
          role: 'menuitem',
          onclick: () => {
            box.hidePopover();
            onclick();
          },
        },
        icon(iconName),
        label
      );
    const box = h(
      'div',
      {
        class: 'menu',
        popover: 'auto',
        role: 'menu',
        onkeydown: (e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          e.preventDefault();
          const items = [...box.querySelectorAll('button')];
          items.at((items.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1)) % items.length).focus();
        },
      },
      h('p', { class: 'menu-path mono', dir: 'ltr' }, store.open.projectDir),
      item(t('menu.folder'), 'folder', () => api.openFolder(store.open.projectDir)),
      store.isHost && store.room && item(t('menu.rename'), 'edit', rename),
      store.isHost && item(t('invite.open'), 'invite', ctx.openInvite),
      others.length > 0 && [h('p', { class: 'menu-title' }, t('menu.switch')), others.map((r) => item(h('bdi', {}, r.roomName), 'chat', () => app.switchRoom(r.roomCode)))],
      h('hr', {}),
      item(t('menu.leave'), 'exit', () => app.leaveRoom())
    );
    box.addEventListener('toggle', (e) => e.newState === 'closed' && box.remove());
    document.body.append(box);
    box.showPopover({ source: menu });
    box.querySelector('button').focus({ focusVisible: false });
  }

  // --- Layout ---

  const people = createPeople(ctx);
  const chat = (ctx.chat = createChat(ctx));
  const composer = (ctx.composer = createComposer(ctx));
  const pinned = createPinned(ctx);
  const work = createWork(ctx);
  const shade = h('div', { class: 'work-shade', onclick: () => toggleWork(false) });
  const body = h('div', { class: 'room-body' }, people.el, h('main', { class: 'talk' }, chat.el, h('div', { class: 'talk-foot' }, pinned.el, composer.el)), shade, work.el);
  const el = h('div', { class: 'view room' }, bar, body);

  function toggleWork(open) {
    el.classList.toggle('with-work', open);
    work.el.inert = !open;
    workBtn.setAttribute('aria-pressed', String(open));
    if (!narrow.matches) localStorage.setItem('work', open ? 'open' : 'closed');
    else if (open) work.el.querySelector('[role=tab][aria-selected=true]').focus({ focusVisible: false });
  }
  const fitWork = () => toggleWork(!narrow.matches && localStorage.getItem('work') !== 'closed');
  narrow.addEventListener('change', fitWork, { signal });

  function openDiff(options) {
    const from = document.activeElement;
    diff?.el.remove();
    diff = createDiffPage({
      ...options,
      onClose: () => {
        diff.el.remove();
        diff = null;
        from?.focus();
      },
    });
    if (narrow.matches) toggleWork(false);
    body.append(diff.el);
    diff.focus();
  }

  // --- Telling a user who is looking at another window ---

  function tell(kind, title, text) {
    if (document.hasFocus() || app.prefs.muted) return;
    playTone(kind);
    api.notify({ title, body: text.slice(0, 180) }).catch(() => {});
  }
  store.on(
    'message',
    (msg) => {
      if (msg.msgType === 'reply' && !msg.targetAgent) tell('message', msg.senderName, msg.body);
      else if (msg.msgType === 'human_directive' && !isMine(store, msg)) tell('message', msg.senderName, msg.body);
    },
    signal
  );
  const askOff = api.onPermission((ask) => {
    store.addAsk(ask);
    tell('ask', t('notify.ask', { name: store.name(ask.agentId) }).replace(/[\u2068\u2069]/g, ''), ask.title);
  });
  signal.addEventListener('abort', askOff);
  store.on('plan', ({ plan, proposedNow }) => proposedNow && tell('ask', t('notify.plan'), plan.title), signal);

  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && narrow.matches && el.classList.contains('with-work')) toggleWork(false);
  });
  store.on('room', drawBar, signal);
  store.on('connection', drawConnection, signal);
  drawBar();
  drawConnection();
  fitWork();
  if (store.messages.length > 0 || store.room) chat.redrawAll();

  const track = () => readTracking(ctx).catch(() => {});
  signal.addEventListener('abort', api.onToolsChanged(track));
  void track();

  // --- Files dropped anywhere in the room ---

  let depth = 0;
  const carriesFiles = (e) => e.dataTransfer?.types.includes('Files');
  const over = (change) => (e) => {
    if (!carriesFiles(e)) return;
    depth = Math.max(0, depth + change);
    el.classList.toggle('dropping', depth > 0);
  };
  el.addEventListener('dragenter', over(1));
  el.addEventListener('dragleave', over(-1));
  el.addEventListener('drop', (e) => {
    depth = 0;
    el.classList.remove('dropping');
    if (carriesFiles(e)) void composer.attach([...e.dataTransfer.files]);
  });
  body.append(h('div', { class: 'drop-hint', 'aria-hidden': 'true' }, icon('attach', 26), t('attach.drop')));

  const togglePanel = () => toggleWork(!el.classList.contains('with-work'));
  function palette() {
    const entry = (label, iconName, run, keys) => ({ label, iconName, run, keys });
    return {
      groups: [
        {
          title: t('palette.actions'),
          items: [
            entry(t('attach.add'), 'attach', composer.pickFiles, 'Ctrl U'),
            entry(t('composer.planFirst'), 'plan', composer.togglePlan, 'Ctrl P'),
            entry(t('agent.add'), 'plus', () => openAddAgent(ctx)),
            store.isHost && entry(t('invite.open'), 'invite', ctx.openInvite),
            entry(t('changes.see'), 'history', () => (toggleWork(true), work.showTab('changes'))),
            entry(t('work.toggle'), 'panel', togglePanel, 'Ctrl B'),
            entry(t('menu.folder'), 'folder', () => api.openFolder(store.open.projectDir)),
            store.isHost && entry(t('menu.rename'), 'edit', rename),
            entry(stop.textContent, store.stopped && store.isHost ? 'play' : 'stop', stopOrResume),
            entry(t('menu.leave'), 'exit', () => app.leaveRoom()),
          ].filter(Boolean),
        },
        { title: t('palette.agents'), items: composer.handles().map(({ agent, handle }) => ({ agent, label: t('palette.writeTo', { name: handle }), run: () => composer.mention(handle) })) },
      ],
      search: async (query) => (await hub.get(`/search?q=${encodeURIComponent(query)}`)).messages.filter(chat.isVisible).map((msg) => ({ msg, run: () => chat.showMessage(msg.id) })),
    };
  }

  return { el, focus: () => composer.focus(), palette, keys: { KeyB: togglePanel, KeyU: composer.pickFiles, KeyP: composer.togglePlan } };
}
