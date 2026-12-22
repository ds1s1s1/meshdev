import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDiff } from '../js/diff.js';
import { targetOf } from '../js/composer.js';
import { parseBlocks, parseInline, textDir } from '../js/markdown.js';
import { shortPath } from '../js/words.js';

const types = (text) => parseBlocks(text).map((b) => b.type);

test('blocks: headings, lists, tables, quotes and code', () => {
  assert.deepEqual(types('# Title\ntext\n\n- a\n- b\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n> q\n\n---\n```js\nx\n```'), ['heading', 'text', 'list', 'table', 'quote', 'rule', 'code']);
  const [list] = parseBlocks('1. one\n   - inner\n   - inner 2\n2. two\n\n   more');
  assert.equal(list.ordered, true);
  assert.equal(list.items.length, 2);
  assert.deepEqual(list.items[0].map((b) => b.type), ['text', 'list']);
  assert.deepEqual(list.items[1].map((b) => b.type), ['text', 'text']);
});

test('a code block that is still being written stays one block', () => {
  const [code] = parseBlocks('```ts\nconst a = 1;\n# not a title');
  assert.equal(code.type, 'code');
  assert.equal(code.code, 'const a = 1;\n# not a title');
});

test('inline marks, and script-like text stays text', () => {
  assert.deepEqual(parseInline('a **b** `c`'), ['a ', { type: 'strong', children: ['b'] }, ' ', { type: 'code', text: 'c' }]);
  assert.deepEqual(parseInline('<img src=x onerror=alert(1)>'), ['<img src=x onerror=alert(1)>']);
  assert.deepEqual(parseInline('[x](javascript:alert)'), [{ type: 'code', text: 'x' }]);
  assert.deepEqual(parseInline('see https://a.dev/x.'), ['see ', { type: 'link', url: 'https://a.dev/x', children: ['https://a.dev/x'] }, '.']);
  assert.deepEqual(parseInline('snake_case_name 2 * 3 * 4'), ['snake_case_name 2 * 3 * 4']);
});

test('long hostile text is parsed quickly', () => {
  const started = performance.now();
  for (const text of ['**a '.repeat(15000), '[a]('.repeat(15000), '`'.repeat(60000), '- '.repeat(30000), '_a '.repeat(20000), '> '.repeat(20000)]) {
    parseBlocks(text).forEach((b) => b.text && parseInline(b.text));
  }
  assert.ok(performance.now() - started < 3000, `took ${performance.now() - started} ms`);
});

test('direction follows the words, not the first letter', () => {
  assert.equal(textDir('Claude عدّل الملف وجربه'), 'rtl');
  assert.equal(textDir('`npm test` خلص بدون أخطاء'), 'rtl');
  assert.equal(textDir('Fixed the login page and ran the tests'), 'ltr');
  assert.equal(textDir('English: "This code has ended, but we have others." Arabic: "هذا الكود انتهى، بس عندنا غيره"'), 'auto');
  assert.equal(textDir('123'), 'auto');
});

test('a mention picks who gets the message', () => {
  const options = [
    { id: 'c', handle: 'Claude' },
    { id: 'c2', handle: 'Claude 2' },
    { id: 'a', handle: 'Antigravity' },
  ];
  assert.equal(targetOf('hello', options), undefined);
  assert.equal(targetOf('@Claude 2 look', options), 'c2');
  assert.equal(targetOf('يا @Claude، شوف', options), 'c');
  assert.equal(targetOf('@الكل اسمعوا', options), 'all');
  assert.equal(targetOf('@Claude @Antigravity', options), 'all');
  assert.equal(targetOf('mail me@Claude', options), undefined);
});

test('diff lines get their line numbers', () => {
  const rows = parseDiff(['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1,2 +1,2 @@ fn', ' a', '-b', '+c', '\\ No newline at end of file']);
  assert.deepEqual(rows, [
    { type: 'hunk', text: 'fn' },
    { type: 'same', old: 1, new: 1, text: 'a' },
    { type: 'del', old: 2, text: 'b' },
    { type: 'add', new: 2, text: 'c' },
  ]);
});

test('a long path keeps its end', () => {
  assert.equal(shortPath('src/app.js'), 'src/app.js');
  assert.equal(shortPath('packages/desktop/renderer/js/main.js', 24), '…/renderer/js/main.js');
});
