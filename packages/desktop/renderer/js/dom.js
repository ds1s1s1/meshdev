const SVG_NS = 'http://www.w3.org/2000/svg';

function fill(el, props, children) {
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'vars') for (const [name, v] of Object.entries(value)) el.style.setProperty(name, v);
    else if (key !== 'value') el.setAttribute(key, value === true ? '' : String(value));
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  if (props.value !== undefined && props.value !== null) el.value = props.value;
  return el;
}

/** Builds an element. Strings become text nodes, so message text can never turn into markup. */
export const h = (tag, props = {}, ...children) => fill(document.createElement(tag), props, children);

const ICONS = {
  folder: 'M2.5 5.5A1.5 1.5 0 0 1 4 4h3.4l1.8 2H16a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5z',
  plus: 'M10 4v12M4 10h12',
  invite: 'M8 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM2.5 16.5c.4-3 2.6-4.5 5.5-4.5s5.1 1.5 5.5 4.5M15.5 6v5M13 8.5h5',
  settings: 'M3 6h8M15 6h2M3 14h2M9 14h8M13 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM7 16a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  stop: 'M6.5 5h7A1.5 1.5 0 0 1 15 6.5v7a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 5 13.5v-7A1.5 1.5 0 0 1 6.5 5z',
  play: 'M7 4.8v10.4l8-5.2z',
  send: 'M10 16V4.5M5 9.5l5-5 5 5',
  down: 'M10 4v11.5M5 10.5l5 5 5-5',
  panel: 'M4.5 4h11a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM12.5 4v12',
  close: 'M5 5l10 10M15 5L5 15',
  check: 'M4 10.5l4 4 8-9',
  copy: 'M8.5 7H15a1.5 1.5 0 0 1 1.5 1.5V15a1.5 1.5 0 0 1-1.5 1.5H8.5A1.5 1.5 0 0 1 7 15V8.5A1.5 1.5 0 0 1 8.5 7zM13 4.5A1.5 1.5 0 0 0 11.5 3H5a2 2 0 0 0-2 2v6.5A1.5 1.5 0 0 0 4.5 13',
  chevron: 'M5.5 8l4.5 4.5L14.5 8',
  back: 'M12.5 4.5L7 10l5.5 5.5',
  external: 'M11.5 3.5h5V8.5M16 4l-6.5 6.5M14.5 11.5v4a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h4',
  file: 'M5 2.5h6.5l4 4v11H5zM11.5 2.5v4h4',
  branch: 'M5.5 6.3v7.4M14.5 8.8c0 3-4 2.5-7.6 5.2M5.5 6.3a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6zM5.5 17.3a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6zM14.5 8.8a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6z',
  history: 'M4 7.2A6.5 6.5 0 1 1 3.6 11M4 3.5v3.7h3.7M10 6.5V10l2.5 1.7',
  warn: 'M10 3.2l7.3 13.1H2.7zM10 8.2v3.6M10 14.1v.1',
  edit: 'M4 16l.7-3.2 8.5-8.5a1.4 1.4 0 0 1 2 0l.5.5a1.4 1.4 0 0 1 0 2l-8.5 8.5z',
  terminal: 'M4.5 4h11a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM6 8l2.2 2L6 12M10.5 12.5H14',
  clock: 'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM10 6.2V10l2.6 1.7',
  trash: 'M4 5.5h12M8 5.5V4h4v1.5M5.5 5.5l.7 11h7.6l.7-11',
  power: 'M10 3v6.5M6.2 5.4a6 6 0 1 0 7.6 0',
  refresh: 'M15.9 11.5a6 6 0 1 1-1.5-5.7L16 7.5M16.2 3.8v3.9h-3.9',
  exit: 'M11 3.5H5v13h6M9 10h8M14.3 7.3L17 10l-2.7 2.7',
  plan: 'M8 5h9M8 10h9M8 15h9M3 5l1 1 1.8-2M3 10l1 1 1.8-2M3.5 15h1.5',
  key: 'M7 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM9.5 10.5L16.5 3.5M13.5 6.5l2.5 2.5',
  search: 'M9 15a6 6 0 1 0 0-12 6 6 0 0 0 0 12zM13.5 13.5L17 17',
  help: 'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM7.9 8.2a2.2 2.2 0 1 1 3.3 1.9c-.8.4-1.2.8-1.2 1.6M10 13.9v.1',
  attach: 'M15.8 9.6l-5.6 5.6a3.6 3.6 0 0 1-5.1-5.1l6-6a2.4 2.4 0 0 1 3.4 3.4l-5.9 5.9a1.2 1.2 0 0 1-1.7-1.7l5.3-5.3',
  chat: 'M4.500 4h11A1.500 1.500 0 0 1 17 5.500v7a1.500 1.500 0 0 1-1.500 1.500H9l-4 3v-3h-.5A1.500 1.500 0 0 1 3 12.500v-7A1.500 1.500 0 0 1 4.500 4z',
  book: 'M10 5.500C8.500 4.300 6 4 3 4v11c3 0 5.500.3 7 1.500 1.500-1.200 4-1.500 7-1.500V4c-3 0-5.500.3-7 1.500zM10 5.500v11',
  bug: 'M7 7.500h6v4.500a3 3 0 0 1-6 0zM7.800 7.500a2.200 2.200 0 0 1 4.400 0M7 10H3.500M16.500 10H13M7.200 13l-2.700 2M12.800 13l2.700 2M7 8L4.800 6M13 8l2.200-2',
  spark: 'M10 3l1.700 5.300L17 10l-5.300 1.700L10 17l-1.700-5.300L3 10l5.300-1.700z',
  minimize: 'M5 10h10',
  maximize: 'M5.5 5.5h9v9h-9z',
  restore: 'M5 7.5h7.5V15H5zM7.5 7.5V5H15v7.5h-2.5',
};

/** Icons are decoration. The button or text around them carries the name. */
export function icon(name, size = 18) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('class', `icon icon-${name}`);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

export function button(label, { iconName, kind = '', onclick, ...props } = {}) {
  return h('button', { type: 'button', class: `btn ${kind}`.trim(), onclick, ...props }, iconName && icon(iconName), label && h('span', {}, label));
}

export function iconButton(iconName, label, onclick, props = {}) {
  return h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, title: label, onclick, ...props }, icon(iconName));
}

export const spinner = () => h('span', { class: 'spinner', 'aria-hidden': 'true' });

/** Antigravity agents are hexagons and Claude agents are circles, as in the app emblem. People are plain squares. */
export function avatar({ name, runtime, color }, size = 32, dot = '') {
  const shape = runtime === 'antigravity' ? 'hex' : runtime ? 'round' : 'square';
  const letter = [...(name || '?').trim()][0]?.toUpperCase() ?? '?';
  return h(
    'span',
    { class: 'avatar', 'aria-hidden': 'true', vars: { '--size': `${size}px`, ...(color ? { '--agent': color } : {}) } },
    h('span', { class: `avatar-shape ${shape}` }, letter),
    dot && h('span', { class: `dot ${dot}` })
  );
}

let toastTimer;
export function toast(message, kind = '') {
  const box = document.getElementById('toast');
  box.className = `toast show ${kind}`;
  box.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove('show'), kind === 'bad' ? 9000 : 4000);
}

/** Opens a native modal dialog and removes it when it closes. Escape and the focus trap come from the browser. */
export function openDialog({ title, body, actions = [], wide = false, closeLabel }) {
  const close = () => dialog.close();
  const dialog = h(
    'dialog',
    { class: `dialog${wide ? ' wide' : ''}`, 'aria-labelledby': 'dialog-title', onclose: () => dialog.remove() },
    h('div', { class: 'dialog-head' }, h('h2', { id: 'dialog-title' }, title), iconButton('close', closeLabel, close)),
    h('div', { class: 'dialog-body' }, body),
    actions.length > 0 && h('div', { class: 'dialog-actions' }, actions)
  );
  dialog.addEventListener('mousedown', (e) => {
    if (e.target === dialog) close();
  });
  document.body.append(dialog);
  dialog.showModal();
  return { dialog, close };
}

export function confirmDialog({ title, text, yes, no, danger = false }) {
  return new Promise((resolve) => {
    let answer = false;
    const { dialog, close } = openDialog({
      title,
      closeLabel: no,
      body: h('p', { class: 'muted' }, text),
      actions: [
        button(yes, {
          kind: danger ? 'danger' : 'primary',
          onclick: () => {
            answer = true;
            close();
          },
        }),
        button(no, { autofocus: true, onclick: () => close() }),
      ],
    });
    dialog.addEventListener('close', () => resolve(answer));
  });
}

export async function copyText(text, btn, doneLabel) {
  await navigator.clipboard.writeText(text);
  const label = btn.querySelector('span') ?? btn;
  const before = label.textContent;
  label.textContent = doneLabel;
  setTimeout(() => (label.textContent = before), 1600);
}
