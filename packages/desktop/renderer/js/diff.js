import { h, icon, iconButton, spinner } from './dom.js';
import { t } from './i18n.js';
import { errorText, shortPath } from './words.js';

const FIRST_LINES = 1200;

/** Turns unified diff lines into rows with line numbers. File headers are dropped, the path is shown above. */
export function parseDiff(source) {
  const lines = source.join('\n').split('\n');
  const rows = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  for (const line of lines) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(line);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      inHunk = true;
      rows.push({ type: 'hunk', text: hunk[3] });
    } else if (line.startsWith('diff --git ')) inHunk = false;
    else if (!inHunk || line.startsWith('\\')) continue;
    else if (line.startsWith('+')) rows.push({ type: 'add', new: newNo++, text: line.slice(1) });
    else if (line.startsWith('-')) rows.push({ type: 'del', old: oldNo++, text: line.slice(1) });
    else if (line.startsWith(' ')) rows.push({ type: 'same', old: oldNo++, new: newNo++, text: line.slice(1) });
  }
  return rows;
}

const SIGN = { add: '+', del: '-', same: ' ' };

function diffRows(rows) {
  return rows.map((r) =>
    r.type === 'hunk'
      ? h('div', { class: 'diff-row hunk' }, h('span', { class: 'no' }), h('span', { class: 'no' }), h('span', { class: 'line' }, `… ${r.text}`))
      : h('div', { class: `diff-row ${r.type}` }, h('span', { class: 'no' }, r.old ?? ''), h('span', { class: 'no' }, r.new ?? ''), h('span', { class: 'line' }, h('span', { class: 'sign' }, SIGN[r.type]), r.text))
  );
}

function fileDiff(file) {
  const rows = parseDiff(file.diff);
  // Files without readable lines come with a sentence from the app instead.
  if (rows.length === 0) return h('p', { class: 'diff-none' }, file.diff.join('\n') || t('diff.noText'));
  const table = h('div', { class: 'diff-table' }, diffRows(rows.slice(0, FIRST_LINES)));
  const box = h('div', { class: 'diff-code', dir: 'ltr', tabindex: '0' }, table);
  if (rows.length > FIRST_LINES) {
    const more = h(
      'button',
      {
        type: 'button',
        class: 'link-btn',
        onclick: () => {
          table.append(...diffRows(rows.slice(FIRST_LINES)));
          more.remove();
        },
      },
      t('diff.rest', { n: rows.length - FIRST_LINES })
    );
    box.append(more);
  }
  return box;
}

export const counts = (file) => h('span', { class: 'counts', dir: 'ltr' }, file.added > 0 && h('span', { class: 'add' }, `+${file.added}`), file.removed > 0 && h('span', { class: 'del' }, `−${file.removed}`));

/** A page over the conversation with the files on one side and the chosen file on the other. */
export function createDiffPage({ title, load, path, actions = [], onClose }) {
  const list = h('ul', { class: 'diff-files' });
  const view = h('div', { class: 'diff-view' }, h('p', { class: 'diff-none' }, spinner()));
  const sum = h('span', { class: 'muted' });
  const close = iconButton('close', t('close'), onClose);
  const el = h(
    'section',
    { class: 'diff-page', 'aria-label': title, onkeydown: (e) => e.key === 'Escape' && onClose() },
    h('header', { class: 'diff-head' }, h('h2', {}, title), sum, h('span', { class: 'grow' }), actions, close),
    h('div', { class: 'diff-main' }, list, view)
  );

  function show(file, btn) {
    list.querySelector('[aria-current]')?.removeAttribute('aria-current');
    btn.setAttribute('aria-current', 'true');
    view.replaceChildren(h('div', { class: 'diff-path', dir: 'ltr' }, icon('file', 16), h('span', {}, file.path), counts(file)), fileDiff(file));
  }

  load()
    .then((diff) => {
      if (!diff.ok) throw new Error(diff.error);
      if (diff.files.length === 0) {
        list.hidden = true;
        view.replaceChildren(h('p', { class: 'diff-none' }, t('changes.none')));
        return;
      }
      sum.textContent = t('changes.files', { n: diff.files.length });
      list.hidden = diff.files.length === 1;
      const buttons = diff.files.map((file) => {
        const slash = file.path.lastIndexOf('/');
        const btn = h(
          'button',
          { type: 'button', title: file.path, onclick: () => show(file, btn) },
          h('span', { class: 'file-name', dir: 'ltr' }, h('span', {}, file.path.slice(slash + 1)), slash > 0 && h('span', { class: 'muted' }, shortPath(file.path.slice(0, slash), 26))),
          counts(file)
        );
        return btn;
      });
      list.replaceChildren(...buttons.map((b) => h('li', {}, b)));
      const index = Math.max(0, diff.files.findIndex((f) => f.path === path));
      show(diff.files[index], buttons[index]);
      buttons[index].scrollIntoView({ block: 'nearest' });
    })
    .catch((err) => view.replaceChildren(h('p', { class: 'form-error' }, errorText(err))));

  return { el, focus: () => close.focus({ focusVisible: false }) };
}
