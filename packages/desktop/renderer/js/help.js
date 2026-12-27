import { button, h, icon, openDialog } from './dom.js';
import { getLang, t } from './i18n.js';
import { keyHint } from './palette.js';

const STEPS = [
  ['send', 'ask'],
  ['chat', 'who'],
  ['plan', 'plan'],
  ['check', 'allow'],
  ['history', 'undo'],
];

/** Shown in the help window and checked by a test against what main.js and room.js listen to. */
export const SHORTCUTS = [
  ['Ctrl K', 'palette'],
  ['Ctrl F', 'find'],
  ['Ctrl U', 'attach'],
  ['Ctrl P', 'plan'],
  ['Ctrl B', 'work'],
  ['Ctrl ,', 'settings'],
  ['F1', 'help'],
  ['@', 'mention'],
  ['Shift Enter', 'line'],
];

export function openHelp(api) {
  if (document.querySelector('dialog[open]')) return;
  openDialog({
    title: t('help.title'),
    closeLabel: t('close'),
    wide: true,
    body: h(
      'div',
      { class: 'help' },
      h('ul', { class: 'help-steps' }, STEPS.map(([iconName, key]) => h('li', {}, icon(iconName, 20), h('div', {}, h('strong', {}, t(`help.${key}`)), h('p', { class: 'muted' }, t(`help.${key}.text`)))))),
      h(
        'section',
        { class: 'help-keys' },
        h('h3', {}, t('help.keys')),
        h('dl', {}, SHORTCUTS.map(([keys, name]) => h('div', {}, h('dt', {}, t(`keys.${name}`)), h('dd', {}, keyHint(keys)))))
      )
    ),
    actions: [
      button(t('help.guide'), { iconName: 'external', onclick: () => api.openExternal(`https://github.com/ds1s1s1/meshdev/blob/main/README${getLang() === 'ar' ? '.ar' : ''}.md`) }),
      button(t('help.report'), { kind: 'quiet', onclick: () => api.openExternal('https://github.com/ds1s1s1/meshdev/issues') }),
    ],
  });
}
