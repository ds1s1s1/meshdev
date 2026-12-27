import { button, copyText, h, icon, spinner, toast } from './dom.js';
import { getLang, t } from './i18n.js';
import { tunnelControl } from './invite.js';
import { RUNTIMES } from './models.js';
import { getTheme, setTheme, titlebar } from './shell.js';
import { errorText } from './words.js';

const row = (label, hint, control) => h('div', { class: 'set-row' }, h('div', {}, h('span', { class: 'set-label' }, label), hint && h('p', { class: 'muted' }, hint)), control);

function choice(label, options, current, onpick) {
  const buttons = options.map(([value, text]) =>
    h(
      'button',
      {
        type: 'button',
        role: 'radio',
        'aria-checked': String(value === current),
        onclick: (e) => {
          for (const b of buttons) b.setAttribute('aria-checked', String(b === e.currentTarget));
          onpick(value);
        },
      },
      text
    )
  );
  return h('div', { class: 'tabs', role: 'radiogroup', 'aria-label': label }, buttons);
}

const toggle = (label, checked, onchange, disabled) => h('input', { type: 'checkbox', role: 'switch', class: 'switch', 'aria-label': label, checked, disabled, onchange: (e) => onchange(e.target.checked, e.target) });

/** The token inside the invite, for tools that connect by hand. Never the host's own token. */
export function inviteToken(code) {
  const base64 = code.replace(/^MESH1:/, '').replace(/-/g, '+').replace(/_/g, '/');
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)).token;
}

export function createSettings(app, session) {
  const { api, signal } = app;
  const store = session?.store;
  const hub = session?.hub;
  const fail = (err) => toast(errorText(err), 'bad');
  const say = (res) => toast(res.message, res.ok ? '' : 'bad');
  const section = (title, ...rows) => h('section', { class: 'set-section' }, h('h2', {}, title), rows);
  const run = (btn, work) => async () => {
    btn.disabled = true;
    await work().catch(fail);
    btn.disabled = false;
  };
  const act = (label, work, props = {}) => {
    const btn = button(label, props);
    btn.addEventListener('click', () => run(btn, work)());
    return btn;
  };

  // --- General ---

  const name = h('input', { type: 'text', dir: 'auto', maxlength: 40, 'aria-label': t('settings.name'), value: app.prefs.ownerName });
  name.addEventListener('change', async () => {
    const ownerName = name.value.trim();
    if (!ownerName) return void (name.value = app.prefs.ownerName);
    app.prefs = await api.savePrefs({ ownerName }).catch((err) => (fail(err), app.prefs));
    toast(t(store ? 'settings.nameNext' : 'saved'));
  });
  const general = section(
    t('settings.general'),
    row(
      t('settings.lang'),
      null,
      choice(t('settings.lang'), [['ar', 'العربية'], ['en', 'English']], getLang(), async (lang) => {
        app.prefs = await api.savePrefs({ lang });
        app.languageChanged();
      })
    ),
    row(t('settings.theme'), null, choice(t('settings.theme'), ['system', 'light', 'dark'].map((x) => [x, t(`theme.${x}`)]), getTheme(), setTheme)),
    row(t('settings.sound'), t('settings.soundText'), toggle(t('settings.sound'), !app.prefs.muted, async (on) => (app.prefs = await api.savePrefs({ muted: !on })))),
    row(t('settings.name'), t('settings.nameText'), name)
  );

  // --- This room ---

  function roomSection() {
    const { room, isHost } = store;
    const patch = async (body) => {
      const res = await hub.post('/settings', body);
      store.apply({ type: 'room.updated', payload: res.room });
      toast(t('saved'));
    };
    const roomName = h('input', { type: 'text', dir: 'auto', maxlength: 120, 'aria-label': t('settings.roomName'), value: room.name, disabled: !isHost });
    roomName.addEventListener('change', () => (roomName.value.trim() ? patch({ name: roomName.value.trim() }).catch(fail) : (roomName.value = store.room.name)));
    const gate = (key) =>
      toggle(
        t(`settings.${key}`),
        room.humanGates[key],
        (on, box) =>
          patch({ humanGates: { [key]: on } }).catch((err) => {
            box.checked = !on;
            fail(err);
          }),
        !isHost
      );
    // Not a number field: in Arabic it would show ٤٠ next to Latin digits everywhere else.
    const limit = h('input', { type: 'text', inputmode: 'numeric', maxlength: 3, 'aria-label': t('settings.limit'), value: room.turnBudget, disabled: !isHost });
    limit.addEventListener('change', () => {
      const n = Math.min(500, Math.max(1, Math.round(Number(limit.value.replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x660)) || room.turnBudget)));
      limit.value = n;
      patch({ turnBudget: n }).catch(fail);
    });
    return section(
      t('settings.room'),
      !isHost && h('p', { class: 'muted' }, t('settings.hostOnly')),
      row(t('settings.roomName'), null, roomName),
      row(t('settings.limit'), t('settings.limitText'), limit),
      row(t('settings.beforeExecute'), t('settings.beforeExecuteText'), gate('beforeExecute')),
      row(t('settings.beforeMerge'), t('settings.beforeMergeText'), gate('beforeMerge'))
    );
  }

  // --- Help: connection check and report ---

  const results = h('ul', { class: 'checks', role: 'status' });
  const doctor = act(
    t('check.run'),
    async () => {
      results.replaceChildren(h('li', {}, spinner(), t('check.running')));
      const { checks } = await api.runDoctor().catch((err) => {
        results.replaceChildren();
        throw err;
      });
      results.replaceChildren(
        ...checks.map((c) =>
          h('li', { class: c.status }, icon(c.status === 'ok' ? 'check' : 'warn'), h('div', {}, h('strong', {}, c.label), h('span', { class: 'muted', dir: 'auto' }, c.detail), c.status !== 'ok' && c.fix && h('p', {}, c.fix)), h('span', { class: 'sr-only' }, t(`check.${c.status}`)))
        )
      );
    },
    { iconName: 'refresh' }
  );
  const report = (format) =>
    act(format === 'md' ? 'Markdown' : 'HTML', async () => {
      const content = await hub.get(`/export?format=${format}`);
      say(await api.saveReportFile({ defaultName: `meshdev-${store.open.roomCode}.${format}`, content, format }));
    });
  const help = section(t('settings.help'), row(t('check.title'), t('check.text'), doctor), results, store && row(t('report.title'), t('report.text'), h('div', { class: 'row' }, report('md'), report('html'))));

  // --- The app itself ---

  const version = h('bdi', { class: 'mono', dir: 'ltr' });
  void api.appVersion().then((v) => (version.textContent = v));
  const update = act(t('about.check'), async () => {
    const res = await api.checkUpdate();
    say(res);
    if (res.url) update.replaceWith(button(t('about.get'), { kind: 'primary', iconName: 'external', onclick: () => api.openExternal(res.url) }));
  });
  const about = section(t('about.title'), row(['MeshDev ', version], t('about.text'), update), row(t('help.title'), t('about.help'), button(t('about.open'), { iconName: 'help', onclick: () => app.openHelp() })));

  // --- Advanced ---

  function webhook() {
    const { room } = store;
    const type = h(
      'select',
      { 'aria-label': t('hook.type') },
      ['none', 'discord', 'telegram', 'generic'].map((x) => h('option', { value: x, selected: room.webhookType === x }, x === 'none' ? t('hook.none') : x === 'generic' ? t('hook.generic') : x[0].toUpperCase() + x.slice(1)))
    );
    const url = h('input', { type: 'url', dir: 'ltr', placeholder: 'https://', 'aria-label': t('hook.url'), value: room.webhookUrl ?? '' });
    const chatId = h('input', { type: 'text', dir: 'ltr', placeholder: 'chat id', 'aria-label': t('hook.chat'), value: room.telegramChatId ?? '' });
    const show = () => {
      url.hidden = type.value === 'none';
      chatId.hidden = type.value !== 'telegram';
    };
    type.addEventListener('change', show);
    show();
    const save = act(t('save'), async () => {
      const res = await hub.post('/settings', { webhookType: type.value, webhookUrl: type.value === 'none' ? null : url.value.trim() || null, telegramChatId: type.value === 'telegram' ? chatId.value.trim() || null : null });
      store.apply({ type: 'room.updated', payload: res.room });
      toast(t('saved'));
    });
    return h('div', { class: 'set-block' }, h('h3', {}, t('hook.title')), h('p', { class: 'muted' }, t('hook.text')), h('div', { class: 'set-fields' }, type, url, chatId, save));
  }

  function rawSetup() {
    const out = h('pre', { class: 'command', dir: 'ltr', tabindex: '0', hidden: true });
    const copy = button(t('copy'), { iconName: 'copy', hidden: true, onclick: () => copyText(out.textContent, copy, t('copied')) });
    const show = act(t('raw.show'), async () => {
      const token = store.isHost ? inviteToken((await api.getInvite()).code) : store.open.token;
      const config = { type: 'http', url: `${hub.base}/mcp`, headers: { Authorization: `Bearer ${token}`, 'x-meshdev-room': store.open.roomCode } };
      out.textContent = JSON.stringify({ mcpServers: { meshdev: config } }, null, 2);
      out.hidden = copy.hidden = false;
      show.hidden = true;
    });
    return h('div', { class: 'set-block' }, h('h3', {}, t('raw.title')), h('p', { class: 'muted' }, t('raw.text')), h('div', { class: 'row' }, show, copy), out);
  }

  function advanced() {
    const connect = h(
      'div',
      { class: 'set-block' },
      h('h3', {}, t('editor.title')),
      h('p', { class: 'muted' }, t('editor.text')),
      h('div', { class: 'row' }, Object.entries(RUNTIMES).map(([runtime, info]) => act(info.name, async () => say(await api.connectEditor(runtime)))))
    );
    return h(
      'details',
      { class: 'set-section advanced' },
      h('summary', {}, h('h2', {}, t('settings.advanced')), h('span', { class: 'muted' }, t('settings.advancedText'))),
      store.isHost && h('div', { class: 'set-block' }, h('h3', {}, t('tunnel.title')), h('p', { class: 'muted' }, t('tunnel.text')), tunnelControl({ api, signal }).el),
      store.isHost && webhook(),
      connect,
      rawSetup()
    );
  }

  if (store && !store.room) store.on('room', () => app.openSettings(), signal);

  const el = h(
    'div',
    { class: 'view settings', onkeydown: (e) => e.key === 'Escape' && app.closeSettings() },
    titlebar({ api, signal, start: h('button', { type: 'button', class: 'btn quiet back', onclick: () => app.closeSettings() }, icon('back'), h('span', {}, t('back'))) }),
    h('main', { class: 'settings-page' }, h('h1', {}, t('settings.title')), general, store?.room && roomSection(), help, about, store?.room && advanced())
  );
  return { el, focus: () => el.querySelector('.back').focus({ focusVisible: false }) };
}
