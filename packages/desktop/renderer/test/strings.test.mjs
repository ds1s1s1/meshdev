import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { STRINGS } from '../js/strings.js';

const dir = new URL('../js/', import.meta.url);
const source = fs
  .readdirSync(dir)
  .filter((f) => f !== 'strings.js')
  .map((f) => fs.readFileSync(new URL(f, dir), 'utf8'))
  .join('\n');
const keys = Object.keys(STRINGS);
const forms = (entry) => (typeof entry === 'string' ? { other: entry } : entry);
const holes = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);

test('every text exists in Arabic and English with the same values', () => {
  for (const key of keys) {
    const { ar, en } = STRINGS[key];
    for (const entry of [ar, en]) {
      assert.ok(entry, `${key} is missing a language`);
      assert.ok(forms(entry).other, `${key} needs an "other" form`);
      for (const text of Object.values(forms(entry))) assert.ok(text.trim() || key === 'list.comma', `${key} is empty`);
    }
    assert.deepEqual(new Set(holes(forms(ar).other)), new Set(holes(forms(en).other)), `${key} uses different values`);
    assert.match(forms(ar).other, /[\u0600-\u06FF]/, `${key} has no Arabic`);
    assert.doesNotMatch(forms(en).other, /[\u0600-\u06FF]/, `${key} has Arabic in the English text`);
  }
});

test('every key used by the interface exists, and none is left over', () => {
  const literals = new Set([...source.matchAll(/['"]([a-z]\w*(?:\.\w+)*)['"]/g)].map((m) => m[1]));
  const called = [...source.matchAll(/\bt(?:Nodes)?\(\s*'([^']+)'/g)].map((m) => m[1]);
  for (const key of called) assert.ok(STRINGS[key], `t('${key}') has no text`);

  const patterns = [...source.matchAll(/\bt(?:Nodes)?\(\s*`([^`]+)`/g)].map((m) => m[1]);
  patterns.push('side.${type}');
  const matchers = patterns.map((p) => new RegExp(`^${p.split(/\$\{[^}]*\}/).map((x) => x.replace(/[\\.]/g, '\\$&')).join('[\\w.]+')}$`));
  matchers.forEach((m, i) => assert.ok(keys.some((k) => m.test(k)), `nothing matches ${patterns[i]}`));
  for (const key of keys) assert.ok(literals.has(key) || matchers.some((m) => m.test(key)), `${key} is never used`);
});

test('keys built from data exist for every value the data can have', async () => {
  const protocol = await import('../../../protocol/dist/index.js');
  const need = [
    ...['command', 'edit', 'other'].flatMap((k) => [`ask.title.${k}`, `ask.always.${k}`]),
    ...['local', 'lan', 'tailscale', 'internet'].flatMap((k) => [`reach.${k}`, `reach.${k}.text`]),
    ...['read', 'edit', 'full'].flatMap((k) => [`access.${k}`, `access.${k}.text`]),
    ...['ok', 'warn', 'fail'].map((k) => `check.${k}`),
    ...['question', 'handoff', 'review', 'blocker', 'proposal', 'reply'].map((k) => `side.${k}`),
  ];
  const { MODELS } = await import('../js/models.js');
  for (const [runtime, models] of Object.entries(MODELS)) {
    for (const m of models) {
      const known = protocol.modelsForRuntime(runtime).find((x) => x.id === m.id);
      assert.deepEqual(m.efforts, known?.efforts, `${m.id} differs from the protocol package`);
      need.push(...m.efforts.map((e) => `effort.${e}`));
    }
  }
  const words = fs.readFileSync(new URL('words.js', dir), 'utf8');
  for (const [, key] of words.matchAll(/'(doing\.\w+)'/g)) if (!['doing.any', 'doing.run'].includes(key)) need.push(`${key}.any`);
  for (const key of need) assert.ok(STRINGS[key], `${key} has no text`);
  for (const type of protocol.MessageTypeSchema.options) {
    if (!['status', 'decision', 'human_directive'].includes(type)) assert.ok(STRINGS[`side.${type}`], `side.${type} has no text`);
  }
});
