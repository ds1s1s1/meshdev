import { avatar, h, icon, iconButton, spinner, toast } from './dom.js';
import { t, tNodes, formatDay, formatTime } from './i18n.js';
import { renderMarkdown, textDir } from './markdown.js';
import { planCard } from './plan.js';
import { RoomStore } from './store.js';
import { errorText, streamWords } from './words.js';

const FIRST_ITEMS = 80;
const MORE_ITEMS = 30;
const MAX_ITEMS = 320;
const GROUP_MS = 5 * 60_000;
const SYSTEM = 'meshdev';
const IDEAS = [
  ['explain', 'book'],
  ['fix', 'bug'],
  ['build', 'spark'],
  ['review', 'check'],
];

/** The hub writes a few lines for agents that the interface already shows in its own way. */
function isVisible(msg) {
  if (msg.senderId === SYSTEM) return msg.msgType === 'handoff';
  return !(msg.msgType === 'status' && /^Proposed plan\b/.test(msg.body));
}

export function isMine(store, msg) {
  return msg.msgType === 'human_directive' && msg.senderName === store.open.ownerName && (msg.senderOwner === 'guest') === !store.isHost;
}

/** answer: an agent speaking to people. side: agents speaking to each other. */
function toneOf(store, msg) {
  if (msg.msgType === 'human_directive') return isMine(store, msg) ? 'mine' : 'human';
  if (msg.senderId === SYSTEM) return 'system';
  return msg.msgType === 'reply' && !msg.targetAgent ? 'answer' : 'side';
}

/** People see what they asked for, not the tool instructions the hub adds for agents. */
function shownBody(msg) {
  if (msg.msgType !== 'human_directive') return msg.body;
  const body = msg.body.replace(/\n\n\([^()]*mesh_plan[^]*\)$/, '');
  const change = /^Change the plan "(.*?)": ([^]*)$/.exec(body);
  return change ? t('plan.changeAsked', { note: change[2] }).replace(/[\u2068\u2069]/g, '') : body;
}

function sideTitle(store, msg) {
  const who = (id) => {
    const agent = store.agents.get(id);
    return h('bdi', { class: 'who', vars: agent ? { '--agent': agent.color } : {} }, agent?.name ?? id);
  };
  const from = who(msg.senderId);
  const targets = msg.targetAgent && msg.targetAgent !== 'all' ? [msg.targetAgent] : msg.recipients;
  if (msg.msgType === 'decision') {
    return /^Approved T\d+/.test(msg.body) && targets[0] ? tNodes('side.approved', { from, to: who(targets[0]) }) : tNodes('side.decision', { from });
  }
  if (msg.msgType === 'status' || (targets.length === 0 && msg.targetAgent !== 'all')) return [from];
  const everyone = msg.targetAgent === 'all' || targets.length >= Math.max(2, store.agents.size - 1);
  const to = everyone ? t('everyone') : targets.map((id, i) => [i > 0 && t('list.comma'), who(id)]);
  const key = msg.msgType === 'review' && /^Changes requested/.test(msg.body) ? 'side.changes' : `side.${msg.msgType}`;
  return tNodes(key, { from, to: h('span', {}, to) });
}

function sideBody(msg) {
  const body = h('div', { class: 'md' });
  renderMarkdown(body, msg.body);
  if (msg.body.length <= 260 && msg.body.split('\n').length <= 4) return body;
  body.classList.add('clamped');
  const more = h(
    'button',
    {
      type: 'button',
      class: 'link-btn',
      'aria-expanded': 'false',
      onclick: () => {
        const open = body.classList.toggle('clamped') === false;
        more.textContent = t(open ? 'less' : 'more');
        more.setAttribute('aria-expanded', String(open));
      },
    },
    t('more')
  );
  return [body, more];
}

function systemLine(store, msg) {
  const task = store.tasks.get(msg.taskId);
  const text = msg.taskId
    ? t('system.taskStarted', { title: task?.title ?? msg.taskId, name: store.name(msg.targetAgent ?? '') })
    : t('system.planDone', { name: store.name(msg.targetAgent ?? '') });
  return h('p', { class: 'system-line', dir: 'auto' }, icon(msg.taskId ? 'play' : 'check', 15), h('span', {}, text));
}

const agentHead = (agent, extra) =>
  h('div', { class: 'entry-head' }, h('bdi', { class: 'who' }, agent.name), agent.isLead && h('span', { class: 'chip' }, t('lead')), extra);

export function createChat(ctx) {
  const { store, hub, signal } = ctx;
  let entries = [];
  let first = 0;
  let stick = true;
  let lastTop = 0;
  let pinnedSize = '';
  let unseen = 0;
  let loading = false;
  const nodes = new Map();
  const live = new Map();
  const dirty = new Set();

  const list = h('div', { class: 'chat-list', role: 'log', 'aria-label': t('chat.label'), 'aria-relevant': 'additions' });
  const liveBox = h('div', { class: 'chat-live', 'aria-live': 'off' });
  const older = h('div', { class: 'chat-older' }, spinner(), t('chat.loading'));
  const empty = h('div', { class: 'chat-empty', hidden: true });
  const column = h('div', { class: 'chat-col' }, older, empty, list, liveBox);
  const scroller = h('div', { class: 'chat-scroll', tabindex: '-1' }, column);
  const jumpLabel = h('span');
  const jump = h('button', { type: 'button', class: 'jump', hidden: true, onclick: () => toBottom() }, icon('down', 16), jumpLabel);
  const el = h('div', { class: 'chat' }, scroller, jump);

  // --- Drawing one entry ---

  function drawMessage(msg, prev) {
    const tone = toneOf(store, msg);
    // An answer always has its name on top, as it had while it was being written, so it does not jump when it is done.
    const near =
      tone !== 'answer' &&
      prev?.msg &&
      prev.msg.senderId === msg.senderId &&
      toneOf(store, prev.msg) === tone &&
      prev.msg.targetAgent === msg.targetAgent &&
      prev.msg.msgType === msg.msgType &&
      new Date(msg.createdAt) - new Date(prev.msg.createdAt) < GROUP_MS;
    const time = h('time', { datetime: msg.createdAt }, formatTime(msg.createdAt));
    const box = h('article', { class: `entry ${tone}${near ? ' near' : ''}` });

    if (tone === 'system') {
      box.append(systemLine(store, msg));
      return box;
    }
    if (tone === 'mine' || tone === 'human') {
      const body = h('div', { class: 'md bubble' });
      renderMarkdown(body, shownBody(msg));
      if (tone === 'human' && !near) box.append(avatar({ name: msg.senderName }), h('div', { class: 'entry-head' }, h('bdi', { class: 'who' }, msg.senderName), time));
      box.append(body);
      if (tone === 'mine') box.append(time);
      return box;
    }

    const agent = store.agents.get(msg.senderId) ?? { name: msg.senderName, runtime: 'claude-code', color: '#8a94a6' };
    box.style.setProperty('--agent', agent.color);
    if (tone === 'side') {
      box.append(
        avatar(agent, 22),
        h('div', { class: 'entry-head' }, h('span', {}, msg.msgType === 'blocker' && icon('warn', 15), sideTitle(store, msg)), time),
        h('div', { class: 'entry-body' }, sideBody(msg))
      );
      return box;
    }
    const body = h('div', { class: 'md entry-body' });
    renderMarkdown(body, msg.body);
    const copy = iconButton('copy', t('copy'), async () => {
      await navigator.clipboard.writeText(msg.body);
      toast(t('copied'));
    }, { class: 'icon-btn entry-copy' });
    box.append(avatar(agent), agentHead(agent, [time, copy]), body);
    return box;
  }

  function draw(index) {
    const entry = entries[index];
    const prev = entries[index - 1];
    const box = entry.plan ? h('article', { class: 'entry plan-entry' }, planCard(ctx, entry.plan)) : drawMessage(entry.msg, prev);
    const newDay = !prev || new Date(prev.at).toDateString() !== new Date(entry.at).toDateString();
    const node = newDay ? h('div', {}, h('div', { class: 'day' }, h('span', {}, formatDay(entry.at))), box) : box;
    nodes.set(entry.key, node);
    return node;
  }

  function redraw(index) {
    if (index < first || index >= entries.length) return;
    const old = nodes.get(entries[index].key);
    old?.replaceWith(draw(index));
  }

  // --- The list of entries: messages, with each plan at the moment it was proposed ---

  const planVisible = (plan) => plan.slices.length > 0;

  function placePlan(plan, at) {
    const index = entries.findIndex((e) => e.at > at);
    const place = index < 0 ? entries.length : index;
    if (place === 0 && store.hasOlder && store.messages.length > 0) return -1;
    entries.splice(place, 0, { key: plan.id, at, plan });
    return place;
  }

  function rebuildEntries() {
    entries = store.messages.filter(isVisible).map((msg) => ({ key: `m${msg.id}`, at: msg.createdAt, msg }));
    for (const plan of store.plans.values()) {
      if (planVisible(plan)) placePlan(plan, plan.status === 'proposed' ? plan.updatedAt : plan.createdAt);
    }
  }

  function redrawAll() {
    older.hidden = true;
    rebuildEntries();
    first = Math.max(0, entries.length - FIRST_ITEMS);
    nodes.clear();
    list.replaceChildren(...entries.slice(first).map((_, i) => draw(first + i)));
    updateEmpty();
    toBottom();
  }

  function appendLast() {
    list.append(draw(entries.length - 1));
    updateEmpty();
    if (stick) trim();
    else {
      unseen++;
      updateJump();
    }
  }

  /** While the reader is at the bottom there is no need to keep thousands of old rows on the page. */
  function trim() {
    const extra = entries.length - first - MAX_ITEMS;
    if (extra <= 0) return;
    for (const entry of entries.slice(first, first + extra + MORE_ITEMS)) {
      nodes.get(entry.key)?.remove();
      nodes.delete(entry.key);
    }
    first += extra + MORE_ITEMS;
  }

  function prepend(count) {
    const fromBottom = scroller.scrollHeight - scroller.scrollTop;
    const start = Math.max(0, first - count);
    const fragment = document.createDocumentFragment();
    for (let i = start; i < first; i++) fragment.append(draw(i));
    const joint = first;
    first = start;
    list.setAttribute('aria-live', 'off');
    setTimeout(() => list.removeAttribute('aria-live'), 500);
    list.prepend(fragment);
    redraw(joint);
    scroller.scrollTop = scroller.scrollHeight - fromBottom;
  }

  /** Goes to a message that search found, and loads the conversation back to it first when it is far. */
  async function showMessage(id) {
    const key = `m${id}`;
    if (loading) return;
    loading = true;
    older.hidden = false;
    try {
      while (store.hasOlder && store.messages.length > 0 && store.messages[0].id > id) {
        const { messages } = await hub.get(`/messages?before=${store.messages[0].id}&limit=500`);
        if (signal.aborted) return;
        store.addOlder(messages);
      }
    } catch (err) {
      toast(errorText(err), 'bad');
    } finally {
      older.hidden = true;
      loading = false;
    }
    rebuildEntries();
    const index = entries.findIndex((e) => e.key === key);
    if (index < 0) return;
    stick = false;
    first = Math.max(0, Math.min(index - MORE_ITEMS, entries.length - FIRST_ITEMS));
    nodes.clear();
    list.replaceChildren(...entries.slice(first).map((_, i) => draw(first + i)));
    const node = nodes.get(key);
    const box = node.matches('.entry') ? node : node.querySelector('.entry');
    box.scrollIntoView({ block: 'center' });
    lastTop = scroller.scrollTop;
    updateJump();
    box.classList.add('found');
    setTimeout(() => box.classList.remove('found'), 2400);
  }

  async function loadEarlier() {
    if (loading) return;
    if (first > 0) return prepend(MORE_ITEMS);
    if (!store.hasOlder || store.messages.length === 0) return;
    loading = true;
    older.hidden = false;
    try {
      const { messages } = await hub.get(`/messages?before=${store.messages[0].id}&limit=${RoomStore.PAGE}`);
      if (signal.aborted) return;
      const firstKey = entries[0]?.key;
      store.addOlder(messages);
      rebuildEntries();
      first = Math.max(0, entries.findIndex((e) => e.key === firstKey));
      older.hidden = true;
      prepend(MORE_ITEMS);
    } catch (err) {
      store.hasOlder = false;
      toast(errorText(err), 'bad');
    } finally {
      older.hidden = true;
      loading = false;
    }
  }

  // --- Answers being written ---

  function drawLive(agentId) {
    const stream = store.streams.get(agentId);
    const agent = store.agents.get(agentId);
    let row = live.get(agentId);
    if (!stream || !agent) {
      row?.box.remove();
      live.delete(agentId);
      return;
    }
    if (!row) {
      const state = h('span', { class: 'live-state' });
      const body = h('div', { class: 'md entry-body' });
      const box = h('div', { class: 'entry answer live', vars: { '--agent': agent.color } }, avatar(agent), agentHead(agent, state), body);
      row = { box, state, body, words: '' };
      live.set(agentId, row);
      liveBox.append(box);
      updateEmpty();
    }
    const words = streamWords(stream, 60);
    if (words !== row.words) {
      row.words = words;
      row.state.replaceChildren(h('span', {}, words), h('span', { class: 'typing', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')));
    }
    if (stream.text) renderMarkdown(row.body, stream.text);
  }

  function scheduleLive(agentId) {
    if (dirty.size === 0) {
      requestAnimationFrame(() => {
        for (const id of dirty) drawLive(id);
        dirty.clear();
      });
    }
    dirty.add(agentId);
  }

  // --- Scrolling ---

  function toBottom() {
    stick = true;
    unseen = 0;
    scroller.scrollTop = scroller.scrollHeight;
    trim();
    updateJump();
  }

  function updateJump() {
    jump.hidden = stick;
    jumpLabel.textContent = unseen > 0 ? t('chat.newMessages', { n: unseen }) : t('chat.toBottom');
  }

  const size = () => `${scroller.scrollHeight}/${scroller.clientHeight}`;

  scroller.addEventListener(
    'scroll',
    () => {
      // The page changed under a reader who is at the bottom. The observer below puts them back there.
      if (stick && size() !== pinnedSize) return;
      const top = scroller.scrollTop;
      const gap = scroller.scrollHeight - top - scroller.clientHeight;
      // One small step up is enough to let go of the bottom, or a growing answer would keep pulling the reader back.
      stick = top < lastTop ? gap < 2 : gap < 48;
      lastTop = top;
      if (stick) unseen = 0;
      updateJump();
      if (scroller.scrollTop < 500) void loadEarlier();
    },
    { passive: true }
  );
  // Runs after layout and before paint, so growing answers and a growing composer never show a gap at the bottom.
  const pin = new ResizeObserver(() => {
    if (stick) scroller.scrollTop = scroller.scrollHeight;
    pinnedSize = size();
  });
  pin.observe(column);
  pin.observe(scroller);
  signal.addEventListener('abort', () => pin.disconnect());

  function updateEmpty() {
    const isEmpty = entries.length === 0 && live.size === 0;
    empty.hidden = !isEmpty;
    if (!isEmpty || empty.childElementCount > 0) return;
    empty.append(
      h('h2', {}, t('empty.title')),
      h('p', { class: 'muted' }, t('empty.text')),
      h(
        'div',
        { class: 'suggestions' },
        IDEAS.map(([name, iconName]) =>
          h(
            'button',
            { type: 'button', class: 'idea', onclick: () => ctx.composer.setText(t(`idea.${name}.ask`)) },
            icon(iconName, 20),
            h('span', {}, h('strong', {}, t(`idea.${name}`)), h('span', { class: 'muted' }, t(`idea.${name}.ask`)))
          )
        )
      ),
      h('p', { class: 'empty-more muted' }, t('empty.more'), ' ', h('button', { type: 'button', class: 'link-btn', onclick: () => ctx.app.openHelp() }, t('empty.help')))
    );
  }

  // --- Store events ---

  store.on('messages', redrawAll, signal);
  store.on(
    'message',
    (msg) => {
      if (msg.msgType === 'reply' && live.has(msg.senderId)) {
        live.get(msg.senderId).box.remove();
        live.delete(msg.senderId);
      }
      if (!isVisible(msg)) return;
      if (isMine(store, msg)) stick = true;
      entries.push({ key: `m${msg.id}`, at: msg.createdAt, msg });
      appendLast();
    },
    signal
  );
  store.on(
    'plan',
    ({ plan, proposedNow }) => {
      if (!planVisible(plan)) return;
      const index = entries.findIndex((e) => e.key === plan.id);
      if (index >= 0 && !proposedNow) {
        entries[index].plan = plan;
        return redraw(index);
      }
      if (index >= 0) {
        entries.splice(index, 1);
        if (index < first) first--;
        nodes.get(plan.id)?.remove();
      }
      entries.push({ key: plan.id, at: plan.updatedAt, plan });
      appendLast();
    },
    signal
  );
  store.on(
    'tasks',
    () =>
      entries.forEach((e, i) => {
        if (e.plan && ['approved', 'executing'].includes(e.plan.status)) redraw(i);
      }),
    signal
  );
  store.on('stream', (agentId) => (agentId ? scheduleLive(agentId) : [...live.keys()].forEach(scheduleLive)), signal);

  return {
    el,
    redrawAll,
    toBottom,
    isVisible,
    showMessage,
    showPlan: (id) => nodes.get(id)?.scrollIntoView({ block: 'center' }),
  };
}
