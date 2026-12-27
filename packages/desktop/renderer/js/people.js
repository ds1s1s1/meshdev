import { avatar, button, confirmDialog, h, icon, iconButton, openDialog, toast } from './dom.js';
import { t } from './i18n.js';
import { MODELS, RUNTIMES } from './models.js';
import { install } from './tracking.js';
import { agentStatus, errorText } from './words.js';

const WORKING = ['thinking', 'writing', 'tool', 'waiting', 'starting'];

export function createPeople(ctx) {
  const { store, api, signal } = ctx;
  const rows = new Map();
  const list = h('div', { class: 'people-list' });
  const el = h(
    'aside',
    { class: 'people', 'aria-label': t('people.label') },
    list,
    store.isHost && h('div', { class: 'people-foot' }, button(t('invite.open'), { iconName: 'invite', kind: 'wide', onclick: () => ctx.openInvite() }))
  );
  let order = '';
  let queued = false;

  function row(agent) {
    const status = h('span', { class: 'person-status' });
    const name = h('span', { class: 'person-name' });
    const face = h('span', { class: 'person-face' });
    const btn = h('button', { type: 'button', class: 'person', 'aria-haspopup': 'dialog', onclick: () => openPanel(ctx, agent.agentId, btn) }, face, h('span', { class: 'person-text' }, name, status));
    return { btn, update };

    function update(a) {
      const now = agentStatus(store, a);
      const sign = [a.name, a.isLead, a.color, now.text, now.tone].join('|');
      if (btn.dataset.sign === sign) return;
      btn.dataset.sign = sign;
      btn.style.setProperty('--agent', a.color);
      face.replaceChildren(avatar(a, 34, now.tone));
      name.replaceChildren(h('bdi', {}, a.name), a.isLead ? h('span', { class: 'chip' }, t('lead')) : '');
      status.textContent = now.text;
      status.title = now.text;
      status.className = `person-status ${now.tone}`;
    }
  }

  function draw() {
    queued = false;
    const agents = [...store.agents.values()];
    const mine = agents.filter((a) => store.locals.has(a.agentId));
    const byOwner = new Map();
    for (const a of agents) if (!store.locals.has(a.agentId)) byOwner.set(a.owner, [...(byOwner.get(a.owner) ?? []), a]);
    const groups = [{ title: t('people.mine'), agents: mine, own: true }, ...[...byOwner].map(([owner, list]) => ({ title: t('people.theirs', { name: owner }), agents: list }))];

    for (const id of rows.keys()) if (!store.agents.has(id)) rows.delete(id);
    for (const a of agents) {
      if (!rows.has(a.agentId)) rows.set(a.agentId, row(a));
      rows.get(a.agentId).update(a);
    }
    const now = JSON.stringify(groups.map((g) => [g.title, g.agents.map((a) => a.agentId)]));
    if (now === order) return;
    order = now;
    list.replaceChildren(
      ...groups.map((g) =>
        h(
          'section',
          { class: 'people-group' },
          h('div', { class: 'group-head' }, h('h2', {}, g.title), g.own && iconButton('plus', t('agent.add'), () => openAddAgent(ctx))),
          g.agents.map((a) => rows.get(a.agentId).btn),
          g.own && mine.length === 0 && h('button', { type: 'button', class: 'empty-add', onclick: () => openAddAgent(ctx) }, icon('plus'), t('people.none'))
        )
      )
    );
  }

  store.on(
    ['agents', 'room'],
    () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(draw);
    },
    signal
  );
  // Usage limits end by the clock, without an event.
  const tick = setInterval(draw, 20_000);
  signal.addEventListener('abort', () => clearInterval(tick));
  draw();
  return { el };
}

export async function openAddAgent({ api, store }) {
  const tools = await api.getTools();
  const problem = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const choices = Object.entries(RUNTIMES).map(([runtime, info]) => {
    const { installed } = tools[info.tool];
    const btn = h(
      'button',
      {
        type: 'button',
        class: 'choice',
        autofocus: installed,
        onclick: async () => {
          if (!installed) {
            close();
            return install(api, info.tool, info.install);
          }
          for (const c of choices) c.disabled = true;
          problem.hidden = true;
          try {
            store.setLocal(await api.startAgent({ runtime }));
            close();
          } catch (err) {
            problem.textContent = errorText(err);
            problem.hidden = false;
            for (const c of choices) c.disabled = false;
          }
        },
      },
      avatar({ name: info.name, runtime, color: info.color }, 36),
      h('span', { class: 'choice-text' }, h('strong', {}, info.name), h('span', { class: 'muted' }, t(installed ? 'agent.addReady' : 'agent.addInstall')))
    );
    return btn;
  });
  const { close } = openDialog({ title: t('agent.add'), closeLabel: t('close'), body: [h('p', { class: 'muted' }, t('agent.addText')), h('div', { class: 'choices' }, choices), problem] });
}

/** A small panel next to the agent's row. It is redrawn only when something it shows changed. */
function openPanel(ctx, agentId, anchor) {
  const { store, hub, api } = ctx;
  const scope = new AbortController();
  document.querySelector('.agent-panel')?.hidePopover();
  const panel = h('div', { class: 'agent-panel', popover: 'auto', role: 'dialog', 'aria-label': store.name(agentId) });
  anchor.classList.add('open');
  let sign = '';

  const attempt = async (work) => {
    try {
      await work();
      return true;
    } catch (err) {
      toast(errorText(err), 'bad');
      return false;
    }
  };

  function draw() {
    const agent = store.agents.get(agentId);
    if (!agent) return panel.hidePopover();
    const local = store.locals.get(agentId);
    const run = store.runs.get(agentId);
    const status = agentStatus(store, agent);
    const off = run ? run.phase === 'stopped' || run.phase === 'error' : local && !local.autoStart;
    const working = WORKING.includes(run?.phase);
    const next = JSON.stringify([agent.isLead, status, off, working, local]);
    if (next === sign) return;
    sign = next;
    const focusKey = document.activeElement?.dataset?.key;

    const save = (patch) => attempt(async () => store.setLocal(await api.updateAgent(agentId, patch)));
    const action = (key, label, iconName, onclick, kind = '') => button(label, { iconName, kind: `item ${kind}`, onclick, 'data-key': key });

    const signIn = () =>
      attempt(async () => {
        const res = await api.signIn(run.runtime);
        toast(res.message, res.ok ? '' : 'bad');
      });
    const actions = [
      store.isHost && !agent.isLead && action('lead', t('agent.makeLead'), 'check', () => attempt(() => hub.post(`/agents/${encodeURIComponent(agentId)}/profile`, { isLead: true }))),
      local && working && action('interrupt', t('agent.interrupt'), 'stop', () => attempt(() => api.interruptAgent(agentId))),
      local && (off ? action('on', t('agent.on'), 'power', () => attempt(async () => store.setLocal(await api.startAgent(local)))) : action('off', t('agent.off'), 'power', () => attempt(() => api.stopAgent(agentId)))),
      (local || store.isHost) &&
        action(
          'remove',
          t('agent.remove'),
          'trash',
          async () => {
            panel.hidePopover();
            if (!(await confirmDialog({ title: t('agent.removeTitle', { name: agent.name }), text: t('agent.removeText'), yes: t('agent.remove'), no: t('cancel'), danger: true }))) return;
            await attempt(async () => {
              if (local) {
                await api.removeAgent(agentId);
                store.removeLocal(agentId);
              }
              if (store.isHost && store.agents.has(agentId)) await hub.request('DELETE', `/agents/${encodeURIComponent(agentId)}`);
            });
          },
          'danger-text'
        ),
    ].filter(Boolean);

    panel.replaceChildren(
      h('header', { class: 'panel-head', vars: { '--agent': agent.color } }, avatar(agent, 38, status.tone), h('div', {}, h('h2', {}, h('bdi', {}, agent.name), agent.isLead && h('span', { class: 'chip' }, t('lead'))), h('p', { class: `person-status ${status.tone}` }, status.text))),
      run?.error?.detail ? h('p', { class: 'panel-error', dir: 'auto' }, run.error.detail) : '',
      run?.error?.code === 'login_required' ? button(t('agent.signIn'), { iconName: 'key', kind: 'primary', onclick: signIn, 'data-key': 'signin' }) : '',
      local ? localFields(agent, local, save) : h('p', { class: 'panel-note' }, t('agent.theirs', { name: agent.owner }), agent.model && h('span', { class: 'mono', dir: 'ltr' }, [agent.model, agent.effort].filter(Boolean).join(', '))),
      h('div', { class: 'panel-actions' }, actions)
    );
    if (focusKey) panel.querySelector(`[data-key="${focusKey}"]`)?.focus();
  }

  store.on(['agents', 'room'], draw, scope.signal);
  ctx.signal.addEventListener('abort', () => scope.abort(), { signal: scope.signal });
  panel.addEventListener('toggle', (e) => {
    if (e.newState !== 'closed') return;
    scope.abort();
    anchor.classList.remove('open');
    panel.remove();
  });
  draw();
  document.body.append(panel);
  panel.showPopover({ source: anchor });
  panel.querySelector('select, button')?.focus({ focusVisible: false });
}

function localFields(agent, local, save) {
  const models = MODELS[local.runtime];
  const known = models.find((m) => m.id === local.model);
  const efforts = known?.efforts ?? models[0].efforts;
  const option = (value, label, current) => h('option', { value, selected: value === current }, label);
  const model = h(
    'select',
    { 'data-key': 'model', onchange: () => save({ model: model.value, effort: MODELS[local.runtime].find((m) => m.id === model.value)?.efforts.includes(local.effort) === false ? '' : local.effort }) },
    option('', t('agent.auto'), local.model),
    models.map((m) => option(m.id, m.name, local.model)),
    local.model && !known && option(local.model, local.model, local.model)
  );
  const effort = h('select', { 'data-key': 'effort', onchange: () => save({ effort: effort.value }) }, option('', t('agent.auto'), local.effort), efforts.map((e) => option(e, t(`effort.${e}`), local.effort)));
  return h(
    'div',
    { class: 'panel-fields' },
    h('label', { class: 'field-row' }, h('span', {}, t('agent.model')), model),
    h('label', { class: 'field-row' }, h('span', {}, t('agent.effort')), effort),
    h(
      'fieldset',
      { class: 'access' },
      h('legend', {}, t('agent.access')),
      ['read', 'edit', 'full'].map((level) =>
        h(
          'label',
          { class: 'access-option' },
          h('input', { type: 'radio', name: 'access', value: level, checked: local.access === level, 'data-key': `access-${level}`, onchange: () => save({ access: level }) }),
          h('span', {}, h('strong', {}, t(`access.${level}`)), h('span', { class: 'muted' }, t(`access.${level}.text`)))
        )
      )
    )
  );
}
