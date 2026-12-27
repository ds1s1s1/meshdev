import { h, icon, iconButton } from './dom.js';
import { t } from './i18n.js';

const THEMES = ['system', 'dark', 'light'];

export const getTheme = () => (THEMES.includes(localStorage.getItem('theme')) ? localStorage.getItem('theme') : 'system');

export function setTheme(theme) {
  localStorage.setItem('theme', theme);
  document.documentElement.dataset.theme = theme;
}

/** The window has no system frame, so this bar also moves, minimises and closes it. */
export function titlebar({ api, signal, start = [], middle = [], end = [] }) {
  const max = iconButton('maximize', t('window.maximize'), () => api.maximize(), { class: 'window-btn' });
  const show = (maximized) => {
    max.replaceChildren(icon(maximized ? 'restore' : 'maximize'));
    const label = t(maximized ? 'window.restore' : 'window.maximize');
    max.title = label;
    max.setAttribute('aria-label', label);
  };
  api.isMaximized().then(show);
  signal.addEventListener('abort', api.onWindowMaximized(show));
  return h(
    'header',
    { class: 'titlebar' },
    h('img', { class: 'emblem', src: './emblem.svg', alt: '' }),
    start,
    h('div', { class: 'titlebar-middle' }, middle),
    end,
    h(
      'div',
      { class: 'window-btns' },
      iconButton('minimize', t('window.minimize'), () => api.minimize(), { class: 'window-btn' }),
      max,
      iconButton('close', t('window.close'), () => api.close(), { class: 'window-btn close' })
    )
  );
}
