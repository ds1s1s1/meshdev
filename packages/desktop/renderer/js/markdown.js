import { h, icon, copyText } from './dom.js';
import { t } from './i18n.js';

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/;
const HEADING = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(\s+)(?=\S)/;
const QUOTE = /^ {0,3}>\s?/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const MAX_DEPTH = 6;

const isTable = (lines, i) => lines[i].includes('|') && lines[i + 1]?.includes('-') && TABLE_RULE.test(lines[i + 1]);
const startsBlock = (lines, i) =>
  FENCE.test(lines[i]) || HEADING.test(lines[i]) || RULE.test(lines[i]) || ITEM.test(lines[i]) || QUOTE.test(lines[i]) || isTable(lines, i);

const cells = (line) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'));

/** Splits text into blocks. Every block keeps its source in `raw`, so a growing answer only redraws its tail. */
export function parseBlocks(text, depth = 0) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const start = i;
    const line = lines[i];
    const add = (block) => blocks.push({ ...block, raw: lines.slice(start, i).join('\n') });
    let m;
    if (!line.trim()) {
      i++;
    } else if ((m = FENCE.exec(line))) {
      const close = new RegExp(`^ {0,3}${m[1][0]}{${m[1].length},}\\s*$`);
      i++;
      const from = i;
      while (i < lines.length && !close.test(lines[i])) i++;
      const code = lines.slice(from, i).join('\n');
      i++;
      add({ type: 'code', lang: m[2], code });
    } else if ((m = HEADING.exec(line))) {
      i++;
      add({ type: 'heading', level: m[1].length, text: m[2] });
    } else if (RULE.test(line)) {
      i++;
      add({ type: 'rule' });
    } else if (isTable(lines, i)) {
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      add({ type: 'table', head, rows });
    } else if (depth < MAX_DEPTH && QUOTE.test(line)) {
      const inner = [];
      while (i < lines.length && QUOTE.test(lines[i])) inner.push(lines[i++].replace(QUOTE, ''));
      add({ type: 'quote', blocks: parseBlocks(inner.join('\n'), depth + 1) });
    } else if (depth < MAX_DEPTH && (m = ITEM.exec(line))) {
      const ordered = /\d/.test(m[2]);
      const first = parseInt(m[2], 10);
      const items = [];
      let item = null;
      let base = 0;
      let offset = 0;
      for (; i < lines.length; i++) {
        const cur = lines[i];
        const im = ITEM.exec(cur);
        const indent = /^\s*/.exec(cur)[0].length;
        if (im && (!item || indent <= base + 1)) {
          if (item && /\d/.test(im[2]) !== ordered) break;
          base = indent;
          offset = im[0].length;
          item = [cur.slice(offset)];
          items.push(item);
        } else if (!cur.trim()) {
          const next = lines[i + 1] ?? '';
          const nextIndent = /^\s*/.exec(next)[0].length;
          if (!next.trim() || (nextIndent < base + 2 && !ITEM.test(next))) break;
          item.push('');
        } else if (indent >= base + 2) {
          item.push(cur.slice(Math.min(indent, offset)));
        } else if (lines[i - 1].trim() && !startsBlock(lines, i)) {
          item.push(cur.trim());
        } else {
          break;
        }
      }
      add({ type: 'list', ordered, start: first, items: items.map((x) => parseBlocks(x.join('\n'), depth + 1)) });
    } else {
      i++;
      while (i < lines.length && lines[i].trim() && !startsBlock(lines, i)) i++;
      add({ type: 'text', text: lines.slice(start, i).join('\n').trim() });
    }
  }
  return blocks;
}

// Lengths are capped so that a long run of unclosed marks cannot make matching slow.
const INLINE =
  /(`{1,3})(.{1,2000}?)(?<!`)\1(?!`)|!?\[([^\]\n]{1,500})\]\(([^()\s]{1,2000})(?:\s+"[^"\n]{0,300}")?\)|(https?:\/\/[^\s<>"'`]{1,2000})|\*\*(?=\S)(.{1,2000}?)(?<=\S)\*\*|~~(?=\S)(.{1,2000}?)(?<=\S)~~|(?<![\w*])\*(?=[^\s*])([^*\n]{1,1000}?)(?<=[^\s*])\*(?![\w*])|(?<![\w_])_(?=[^\s_])([^_\n]{1,1000}?)(?<=[^\s_])_(?![\w_])|\\([\\`*_{}[\]()#+\-.!|~])/gs;

/** Splits a line of text into tokens: plain strings and {type, ...} objects. */
export function parseInline(text, depth = 0) {
  if (depth > 4) return [text];
  const out = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[2] !== undefined) out.push({ type: 'code', text: m[2] });
    else if (m[3] !== undefined) {
      // A link to a file of the project is common in agent answers. It is a name here, not a place to go.
      if (/^https?:\/\//i.test(m[4])) out.push({ type: 'link', url: m[4], children: parseInline(m[3], depth + 1) });
      else out.push({ type: 'code', text: m[3].replaceAll('`', '') });
    } else if (m[5] !== undefined) {
      const url = m[5].replace(/[.,;:!?،؛؟)\]*]+$/, (tail) => (tail.startsWith(')') && m[5].includes('(') ? ')' : ''));
      out.push({ type: 'link', url, children: [url] });
      last = m.index + url.length;
      if (last < m.index + m[0].length) out.push(text.slice(last, m.index + m[0].length));
      last = m.index + m[0].length;
    } else if (m[6] !== undefined) out.push({ type: 'strong', children: parseInline(m[6], depth + 1) });
    else if (m[7] !== undefined) out.push({ type: 's', children: parseInline(m[7], depth + 1) });
    else if (m[8] !== undefined || m[9] !== undefined) out.push({ type: 'em', children: parseInline(m[8] ?? m[9], depth + 1) });
    else out.push(m[10]);
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/**
 * Reading direction of a block. The browser's "auto" looks only at the first letter, which turns an Arabic
 * sentence that starts with "Claude" or a file name around, so this counts words instead.
 */
export function textDir(text) {
  const plain = text.replace(/`[^`]*`|https?:\/\/\S+|\S*[/\\]\S*|\S+\.\w{1,5}\b/g, ' ');
  const arabic = plain.match(/[\u0600-\u06FF]{2,}/g)?.length ?? 0;
  const latin = plain.match(/[A-Za-z]{2,}/g)?.length ?? 0;
  if (arabic * 2 < latin) return 'ltr';
  return arabic > 0 && arabic >= latin ? 'rtl' : 'auto';
}

function inlineNodes(tokens) {
  return tokens.map((tok) => {
    if (typeof tok === 'string') return tok.split('\n').flatMap((part, i) => (i === 0 ? [part] : [h('br'), part]));
    if (tok.type === 'code') return h('code', { dir: 'ltr' }, tok.text);
    if (tok.type === 'link') {
      return h(
        'a',
        {
          href: tok.url,
          onclick: (e) => {
            e.preventDefault();
            window.meshdev.openExternal(tok.url);
          },
        },
        inlineNodes(tok.children)
      );
    }
    return h(tok.type, {}, inlineNodes(tok.children));
  });
}

const inline = (tag, text, props = {}) => h(tag, { dir: textDir(text), ...props }, inlineNodes(parseInline(text)));

function codeBlock({ lang, code }) {
  const body =
    lang === 'diff'
      ? code.split('\n').map((l) => h('span', { class: l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : '' }, `${l}\n`))
      : code;
  const copy = h('button', { type: 'button', class: 'btn small quiet', onclick: () => copyText(code, copy, t('copied')) }, icon('copy', 15), h('span', {}, t('copy')));
  return h('div', { class: 'code' }, h('div', { class: 'code-head' }, h('span', { dir: 'ltr' }, lang), copy), h('pre', { dir: 'ltr', tabindex: '0' }, h('code', {}, body)));
}

function blockNode(b) {
  switch (b.type) {
    case 'code':
      return codeBlock(b);
    case 'heading':
      return inline(`h${Math.min(b.level + 2, 6)}`, b.text);
    case 'rule':
      return h('hr');
    case 'quote':
      return h('blockquote', { dir: textDir(b.raw) }, b.blocks.map(blockNode));
    case 'list': {
      const items = b.items.map((blocks) => h('li', {}, blocks.length === 1 && blocks[0].type === 'text' ? inlineNodes(parseInline(blocks[0].text)) : blocks.map(blockNode)));
      return h(b.ordered ? 'ol' : 'ul', { dir: textDir(b.raw), start: b.ordered && b.start !== 1 ? b.start : null }, items);
    }
    case 'table': {
      const row = (tag, r) => h('tr', {}, b.head.map((_, i) => inline(tag, r[i] ?? '')));
      return h('div', { class: 'table-wrap', tabindex: '0' }, h('table', { dir: textDir(b.raw) }, h('thead', {}, row('th', b.head)), h('tbody', {}, b.rows.map((r) => row('td', r)))));
    }
    default:
      return inline('p', b.text);
  }
}

/** Draws `text` into `el`. Called again with a longer text it keeps every block that did not change. */
export function renderMarkdown(el, text) {
  const blocks = parseBlocks(text);
  const before = el.markdownRaw ?? [];
  let same = 0;
  while (same < before.length && same < blocks.length && before[same] === blocks[same].raw) same++;
  while (el.childNodes.length > same) el.lastChild.remove();
  el.append(...blocks.slice(same).map(blockNode));
  el.markdownRaw = blocks.map((b) => b.raw);
}
