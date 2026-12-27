import { avatar, h, icon } from './dom.js';
import { formatAgo, t } from './i18n.js';

const MAX_PER_GROUP = 8;

/** Arabic is typed with and without hamza and vowel marks, and people expect both to match. */
export function plain(text) {
  return text
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه');
}

export function matches(text, query) {
  const hay = plain(text);
  return plain(query)
    .split(/\s+/)
    .every((word) => hay.includes(word));
}

/** The part of a long message around the first word that was searched for. */
export function snippet(body, query, max = 110) {
  const flat = body.replace(/[`*#|]+/g, '').replace(/\s+/g, ' ').trim();
  const at = Math.max(0, flat.toLowerCase().indexOf(query.trim().split(/\s+/)[0].toLowerCase()));
  const start = at > 40 ? at - 30 : 0;
  return `${start > 0 ? '…' : ''}${flat.slice(start, start + max)}${flat.length > start + max ? '…' : ''}`;
}

export const keyHint = (keys) => h('kbd', { dir: 'ltr' }, keys);

/**
 * One place for every action, room and message. `groups` is a list of `{title, items}`, an item is
 * `{label, iconName | agent, keys, also, run}`. `search(text)` finds messages and may be missing.
 */
export function openPalette({ groups, search }) {
  if (document.querySelector('dialog[open]')) return;
  let shown = [];
  let active = 0;
  let found = null;
  let timer = 0;
  let turn = 0;

  const input = h('input', {
    type: 'text',
    dir: 'auto',
    maxlength: 200,
    placeholder: t(search ? 'palette.placeholder' : 'palette.placeholderStart'),
    'aria-label': t('palette.title'),
    role: 'combobox',
    'aria-expanded': 'true',
    'aria-controls': 'palette-list',
    'aria-autocomplete': 'list',
    autocomplete: 'off',
    spellcheck: 'false',
  });
  const list = h('div', { class: 'palette-list', id: 'palette-list', role: 'listbox', 'aria-label': t('palette.title') });
  const dialog = h('dialog', { class: 'dialog palette', 'aria-label': t('palette.title'), onclose: () => (clearTimeout(timer), dialog.remove()) }, h('div', { class: 'palette-box' }, icon('search'), input), list);

  function choose(item) {
    dialog.close();
    item.run();
  }

  function mark(next) {
    active = next;
    for (const [i, el] of list.querySelectorAll('[role=option]').entries()) {
      el.setAttribute('aria-selected', String(i === active));
      if (i === active) el.scrollIntoView({ block: 'nearest' });
    }
    if (shown.length > 0) input.setAttribute('aria-activedescendant', `palette-${active}`);
    else input.removeAttribute('aria-activedescendant');
  }

  function draw() {
    const query = input.value.trim();
    const visible = groups.map((g) => ({ ...g, items: g.items.filter((x) => !query || matches(`${x.label} ${x.also ?? ''}`, query)).slice(0, query ? MAX_PER_GROUP : undefined) }));
    if (query && found) visible.push({ title: t('palette.messages'), items: found });
    shown = visible.flatMap((g) => g.items);
    let index = 0;
    list.replaceChildren(
      ...visible
        .filter((g) => g.items.length > 0)
        .map((g) =>
          h(
            'div',
            { role: 'group', 'aria-label': g.title },
            h('p', { class: 'palette-title', 'aria-hidden': 'true' }, g.title),
            g.items.map((item) => {
              const at = index++;
              return h(
                'div',
                { class: 'palette-item', role: 'option', id: `palette-${at}`, onclick: () => choose(item), onmousemove: () => at !== active && mark(at) },
                item.agent ? avatar(item.agent, 22) : icon(item.iconName),
                h('span', { class: 'palette-text' }, h('span', { dir: 'auto' }, item.label), item.note && h('span', { class: 'muted' }, item.note)),
                item.keys && keyHint(item.keys)
              );
            })
          )
        )
    );
    if (shown.length === 0) list.append(h('p', { class: 'palette-none muted', role: 'status' }, t(query.length > 1 && search && !found ? 'palette.searching' : 'palette.none')));
    mark(0);
  }

  async function look() {
    const query = input.value.trim();
    const mine = ++turn;
    if (!search || query.length < 2) return void (found = null);
    const messages = await search(query).catch(() => []);
    if (mine !== turn || !dialog.isConnected) return;
    found = messages.slice(0, 12).map(({ msg, run }) => ({ iconName: 'chat', label: snippet(msg.body, query), note: [h('bdi', {}, msg.senderName), ' · ', formatAgo(msg.createdAt)], run }));
    draw();
  }

  input.addEventListener('input', () => {
    found = null;
    turn++;
    draw();
    clearTimeout(timer);
    timer = setTimeout(look, 180);
  });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && shown.length > 0) {
      e.preventDefault();
      mark((active + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length);
    } else if (e.key === 'Enter' && shown[active]) {
      e.preventDefault();
      choose(shown[active]);
    }
  });
  dialog.addEventListener('mousedown', (e) => e.target === dialog && dialog.close());
  draw();
  document.body.append(dialog);
  dialog.showModal();
  input.focus();
}
