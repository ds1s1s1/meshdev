import { avatar, h, icon, iconButton, spinner, toast } from './dom.js';
import { t, tNodes } from './i18n.js';
import { textDir } from './markdown.js';
import { errorText, shortPath } from './words.js';

const END = String.raw`(?=$|[\s.,،:;!?؟])`;
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** For the agents. chat.js takes it off again, so people only see what they wrote. */
const PLAN_FIRST = '(Answer with a plan first: use mesh_plan with action "propose", and change nothing before it is approved.)';

/** Two people may both bring an agent called Claude, so the owner is added when the name alone is not enough. */
export function handles(agents) {
  return agents.map((a) => ({
    id: a.agentId,
    agent: a,
    handle: agents.filter((b) => b.name === a.name).length > 1 ? `${a.name} (${a.owner})` : a.name,
  }));
}

/** Who a text is addressed to: undefined for the lead, an agent id, or "all". */
export function targetOf(text, options) {
  if (new RegExp(`(?:^|\\s)@(?:الكل|everyone|all)${END}`, 'i').test(text)) return 'all';
  let rest = text;
  const found = [];
  for (const o of [...options].sort((a, b) => b.handle.length - a.handle.length)) {
    const pattern = new RegExp(`(^|\\s)@${escape(o.handle)}${END}`, 'giu');
    if (!pattern.test(rest)) continue;
    rest = rest.replace(pattern, ' ');
    found.push(o.id);
  }
  // The hub takes one name or everyone, so two names out of three still means everyone. The hint line says so.
  return found.length > 1 ? 'all' : found[0];
}

export function createComposer(ctx) {
  const { store, hub, api, signal } = ctx;
  const draftKey = `draft:${store.open.roomCode}`;
  let options = [];
  let active = 0;
  let sending = false;

  const input = h('textarea', {
    rows: 1,
    maxlength: 16000,
    placeholder: t('composer.placeholder'),
    'aria-label': t('composer.placeholder'),
    role: 'combobox',
    'aria-expanded': 'false',
    'aria-autocomplete': 'list',
    'aria-controls': 'mention-list',
    value: localStorage.getItem(draftKey) ?? '',
  });
  const menu = h('ul', { class: 'mentions', id: 'mention-list', role: 'listbox', 'aria-label': t('composer.pick'), hidden: true });
  const hint = h('button', { type: 'button', class: 'to-btn', title: t('composer.pick'), onclick: () => insertAt() });
  const send = h('button', { type: 'submit', class: 'send', 'aria-label': t('composer.send'), title: t('composer.send') }, icon('send', 19));
  const problem = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const picker = h('input', { type: 'file', multiple: true, hidden: true });
  const attachBtn = iconButton('attach', `${t('attach.add')} (Ctrl U)`, () => picker.click());
  const plan = h('button', { type: 'button', class: 'plan-btn', 'aria-pressed': 'false', title: t('composer.planFirstText'), onclick: () => togglePlan() }, icon('plan', 15), h('span', {}, t('composer.planFirst')));
  const chips = h('ul', { class: 'chips', 'aria-label': t('attach.files') });
  const el = h(
    'form',
    { class: 'composer', onsubmit: submit },
    menu,
    problem,
    h('div', { class: 'composer-box' }, chips, input, h('div', { class: 'composer-row' }, attachBtn, plan, hint, h('span', { class: 'keys' }, t('composer.keys')), send))
  );

  // --- Files ---

  function drawChips() {
    chips.replaceChildren(
      ...store.attachments.map((path) =>
        h('li', {}, icon('file', 15), h('bdi', { dir: 'ltr' }, shortPath(path.replace(/^\.meshdev\/attachments\/\d+-/, ''), 32)), iconButton('close', t('attach.remove', { name: path }), () => {
          store.attachments = store.attachments.filter((x) => x !== path);
          drawChips();
          input.focus();
        }))
      )
    );
    refresh();
  }

  async function attach(files) {
    for (const file of files) {
      try {
        const path = api.pathOf(file);
        const at = await api.attachFile({ name: file.name || 'file', ...(path ? { path } : { data: new Uint8Array(await file.arrayBuffer()) }) });
        if (!store.attachments.includes(at)) store.attachments = [...store.attachments, at];
      } catch (err) {
        toast(errorText(err), 'bad');
      }
    }
    drawChips();
    input.focus();
  }

  function togglePlan() {
    plan.setAttribute('aria-pressed', String(plan.getAttribute('aria-pressed') !== 'true'));
    input.focus();
  }

  picker.addEventListener('change', () => {
    void attach([...picker.files]);
    picker.value = '';
  });
  input.addEventListener('paste', (e) => {
    if (e.clipboardData.files.length === 0) return;
    e.preventDefault();
    void attach([...e.clipboardData.files]);
  });

  const everyone = () => ({ id: 'all', handle: t('everyone'), agent: null });
  const list = () => handles([...store.agents.values()]);

  function refresh() {
    const dir = textDir(input.value);
    input.dir = input.value.trim() && dir !== 'auto' ? dir : document.documentElement.dir;
    const target = targetOf(input.value, list());
    const agent = target && target !== 'all' ? store.agents.get(target) : store.lead;
    const name = agent && h('bdi', { class: 'who', vars: { '--agent': agent.color } }, agent.name);
    const words =
      store.agents.size === 0
        ? [store.room && t('composer.nobody')].filter(Boolean)
        : target === 'all'
          ? [t('composer.toAll', { n: store.agents.size })]
          : tNodes(target ? 'composer.to' : 'composer.toLead', { name });
    hint.replaceChildren(h('span', {}, words));
    if (store.stopped) hint.append(h('span', { class: 'muted' }, t('composer.afterContinue')));
    send.disabled = sending || (!input.value.trim() && store.attachments.length === 0);
  }

  // --- The @ list ---

  const query = () => /(?:^|\s)@([^\s@]*)$/u.exec(input.value.slice(0, input.selectionStart));

  function openMenu() {
    const q = query()?.[1].toLowerCase();
    options = q === undefined ? [] : [...list(), everyone()].filter((o) => o.handle.toLowerCase().includes(q));
    active = 0;
    drawMenu();
  }

  function drawMenu() {
    menu.hidden = options.length === 0;
    input.setAttribute('aria-expanded', String(!menu.hidden));
    menu.replaceChildren(
      ...options.map((o, i) =>
        h(
          'li',
          {
            role: 'option',
            id: `mention-${i}`,
            'aria-selected': String(i === active),
            onmousedown: (e) => {
              e.preventDefault();
              choose(o);
            },
          },
          o.agent ? avatar(o.agent, 24) : h('span', { class: 'avatar all' }, icon('invite', 16)),
          h('bdi', {}, o.handle),
          o.agent?.isLead && h('span', { class: 'chip' }, t('lead'))
        )
      )
    );
    if (menu.hidden) input.removeAttribute('aria-activedescendant');
    else input.setAttribute('aria-activedescendant', `mention-${active}`);
  }

  function choose(option) {
    const end = input.selectionStart;
    const start = end - query()[1].length;
    input.setRangeText(`${option.handle} `, start, end, 'end');
    options = [];
    drawMenu();
    changed();
  }

  function insertAt() {
    const before = input.value.slice(0, input.selectionStart);
    input.focus();
    if (!query()) input.setRangeText(before && !/\s$/.test(before) ? ' @' : '@', input.selectionStart, input.selectionEnd, 'end');
    changed();
    openMenu();
  }

  function changed() {
    localStorage.setItem(draftKey, input.value);
    refresh();
  }

  input.addEventListener('input', () => {
    changed();
    openMenu();
  });
  input.addEventListener('blur', () => {
    options = [];
    drawMenu();
  });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (options.length > 0) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        active = (active + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
        return drawMenu();
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        return choose(options[active]);
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        options = [];
        return drawMenu();
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      el.requestSubmit();
    }
  });

  // --- Sending ---

  async function submit(e) {
    e.preventDefault();
    const text = input.value;
    const files = store.attachments;
    if (sending || (!text.trim() && files.length === 0)) return;
    if (store.room && store.agents.size === 0) return showProblem(t('composer.nobodyHelp'));
    sending = true;
    problem.hidden = true;
    send.replaceChildren(spinner());
    // Emptied now, so the next message can be typed while this one is on its way.
    input.value = '';
    store.attachments = [];
    const wantsPlan = plan.getAttribute('aria-pressed') === 'true';
    plan.setAttribute('aria-pressed', 'false');
    input.focus();
    drawChips();
    try {
      const { ownerName } = store.open;
      await hub.post('/messages', {
        msgType: 'human_directive',
        senderId: `human:${ownerName.slice(0, 58)}`,
        senderName: ownerName,
        body: [text.trim(), files.length > 0 && `${t('attach.files')}:\n${files.map((f) => `- \`${f}\``).join('\n')}`, wantsPlan && PLAN_FIRST].filter(Boolean).join('\n\n'),
        targetAgent: targetOf(text, list()),
      });
      ctx.chat.toBottom();
    } catch (err) {
      input.value = input.value ? `${text}\n${input.value}` : text;
      store.attachments = [...files, ...store.attachments];
      plan.setAttribute('aria-pressed', String(wantsPlan));
      drawChips();
      showProblem(`${errorText(err)} ${t('composer.kept')}`);
    } finally {
      sending = false;
      send.replaceChildren(icon('send', 19));
      changed();
    }
  }

  function showProblem(text) {
    problem.textContent = text;
    problem.hidden = false;
  }

  store.on(['agents', 'room'], refresh, signal);
  drawChips();

  return {
    el,
    focus: () => input.focus(),
    attach,
    pickFiles: () => picker.click(),
    togglePlan,
    handles: list,
    mention(handle) {
      input.value = `@${handle} ${input.value}`;
      input.focus();
      changed();
    },
    setText(text) {
      input.value = text;
      input.focus();
      changed();
    },
  };
}
