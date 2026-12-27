import { avatar, button, h, icon, toast } from './dom.js';
import { t, tNodes } from './i18n.js';
import { trackingButton } from './tracking.js';
import { errorText } from './words.js';

const MORE_REPLIES = 20;

/** Cards above the composer that wait for the user: permission, the replies limit, and the stopped state. */
export function createPinned(ctx) {
  const { store, hub, api, signal } = ctx;
  const el = h('div', { class: 'pinned', 'aria-live': 'assertive' });
  const laterKey = `untracked:${store.open.projectDir}`;
  let shown = '';

  function permissionCard(ask, count) {
    const agent = store.agents.get(ask.agentId) ?? { name: ask.agentId, runtime: 'claude-code' };
    const name = h('bdi', { class: 'who', vars: { '--agent': agent.color ?? '' } }, agent.name);
    const answer = async (decision) => {
      for (const b of buttons) b.disabled = true;
      try {
        await api.answerPermission(ask.id, decision);
        store.closeAsk(ask.id);
      } catch (err) {
        toast(errorText(err), 'bad');
        for (const b of buttons) b.disabled = false;
      }
    };
    const buttons = [
      button(t('ask.allow'), { kind: 'primary', onclick: () => answer('allow') }),
      button(t(`ask.always.${ask.kind}`), { onclick: () => answer('always') }),
      button(t('ask.deny'), { kind: 'quiet', onclick: () => answer('deny') }),
    ];
    const extra = ask.detail.trim() && ask.detail.trim() !== ask.title.trim();
    return h(
      'section',
      { class: 'card ask', role: 'group', 'aria-label': t('ask.label') },
      h('header', { class: 'card-head' }, avatar(agent, 28), h('h3', {}, tNodes(`ask.title.${ask.kind}`, { name })), count > 1 && h('span', { class: 'count' }, t('ask.more', { n: count - 1 }))),
      h('pre', { class: 'command', dir: 'ltr', tabindex: '0' }, ask.title),
      extra && h('details', { class: 'ask-detail' }, h('summary', {}, t('ask.detail')), h('pre', { dir: 'ltr', tabindex: '0' }, ask.detail)),
      h('footer', { class: 'card-actions' }, buttons)
    );
  }

  function noticeCard(kind, iconName, title, text, action) {
    return h('section', { class: `card notice ${kind}` }, icon(iconName, 20), h('div', { class: 'notice-text' }, h('h3', {}, title), h('p', {}, text)), action);
  }

  function limitCard() {
    const more = button(t('limit.continue'), {
      kind: 'primary',
      onclick: async () => {
        more.disabled = true;
        try {
          await hub.post('/budget', { delta: MORE_REPLIES });
        } catch (err) {
          toast(errorText(err), 'bad');
          more.disabled = false;
        }
      },
    });
    return noticeCard('', 'clock', t('limit.title', { n: store.room.turnBudget }), t(store.isHost ? 'limit.text' : 'limit.textGuest'), store.isHost && more);
  }

  function stoppedCard() {
    const go = button(t('continue'), { kind: 'primary', iconName: 'play', onclick: () => ctx.resume(go) });
    return noticeCard('stopped', 'stop', t('stopped.title'), t(store.isHost ? 'stopped.text' : 'stopped.textGuest'), store.isHost && go);
  }

  /** Agents change files, so a folder where nothing can be undone is worth one question. */
  function trackingCard() {
    const later = button(t('track.later'), {
      kind: 'quiet',
      onclick: () => {
        localStorage.setItem(laterKey, '1');
        draw();
      },
    });
    return noticeCard('', 'history', t('track.title'), t(store.tracking === 'missing' ? 'track.textMissing' : 'track.text'), [trackingButton(ctx), later]);
  }

  function draw() {
    const untracked = store.tracking !== 'on' && !localStorage.getItem(laterKey);
    const asks = [...store.asks.values()];
    const limit = store.room?.status === 'awaiting_approval' && !store.stopped;
    const now = [asks[0]?.id, asks.length, limit && store.room.turnBudget, store.stopped, untracked && store.tracking].join('|');
    // Redrawing an unchanged card would take the focus away from its buttons.
    if (now === shown) return;
    const hadFocus = el.contains(document.activeElement);
    shown = now;
    el.replaceChildren(...[asks.length > 0 && permissionCard(asks[0], asks.length), store.stopped && stoppedCard(), limit && limitCard(), untracked && asks.length === 0 && trackingCard()].filter(Boolean));
    // Never onto the next Allow button: a second Enter would approve a command nobody read.
    if (hadFocus) (el.querySelector('.command') ?? ctx.composer.el.querySelector('textarea')).focus();
  }

  store.on(['asks', 'room', 'tracking'], draw, signal);
  draw();
  return { el };
}
