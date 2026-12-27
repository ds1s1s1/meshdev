import { button, confirmDialog, copyText, h, icon, openDialog, spinner, toast } from './dom.js';
import { t } from './i18n.js';
import { install } from './tracking.js';
import { errorText } from './words.js';

/** Start and stop of the internet link, shared by the invite dialog and the settings page. */
export function tunnelControl({ api, signal }, onChange) {
  const refresh =
    onChange ??
    (() =>
      api.getInvite().then(
        (invite) => showReach(invite.reach),
        () => undefined
      ));
  const showReach = (reach) => {
    start.hidden = reach === 'internet';
    stop.hidden = !start.hidden;
  };
  const status = h('p', { class: 'muted', role: 'status' });
  const start = button(t('invite.goOnline'), {
    iconName: 'external',
    onclick: async () => {
      start.disabled = true;
      status.replaceChildren(spinner(), t('invite.starting'));
      try {
        if (!(await api.getTools()).cloudflared.installed) {
          await install(api, 'cloudflared', 'https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/');
          status.textContent = t('invite.needsTool');
          start.disabled = false;
          return;
        }
        const res = await api.startTunnel();
        status.textContent = res.message;
        status.className = res.ok ? 'muted' : 'form-error';
        if (res.ok) void refresh();
      } catch (err) {
        status.textContent = errorText(err);
        status.className = 'form-error';
      }
      start.disabled = false;
    },
  });
  const stop = button(t('invite.goOffline'), {
    kind: 'quiet',
    onclick: async () => {
      await api.stopTunnel();
      status.textContent = '';
      void refresh();
    },
  });
  const off = api.onTunnel(refresh);
  signal.addEventListener('abort', off);
  showReach('');
  if (!onChange) void refresh();
  return { el: h('div', { class: 'tunnel' }, h('div', { class: 'row' }, start, stop), status), showReach };
}

export async function openInvite(ctx) {
  const scope = new AbortController();
  const holder = h('div', { class: 'invite' }, h('p', { class: 'muted' }, spinner(), t('invite.making')));
  const { dialog } = openDialog({ title: t('invite.title'), closeLabel: t('close'), body: holder });
  dialog.addEventListener('close', () => scope.abort());
  const tunnel = tunnelControl({ api: ctx.api, signal: scope.signal }, () => draw());

  async function renew() {
    if (!(await confirmDialog({ title: t('invite.renewTitle'), text: t('invite.renewText'), yes: t('invite.renewYes'), no: t('cancel'), danger: true }))) return;
    await draw(ctx.api.renewInvite);
    toast(t('invite.renewed'));
  }

  async function draw(get = ctx.api.getInvite) {
    let invite;
    try {
      invite = await get();
    } catch (err) {
      holder.replaceChildren(h('p', { class: 'form-error' }, errorText(err)));
      return;
    }
    if (scope.signal.aborted) return;
    tunnel.showReach(invite.reach);
    const first = !holder.querySelector('.invite-main');
    const copy = button(t('invite.copy'), { iconName: 'copy', kind: 'primary', onclick: () => copyText(invite.code, copy, t('copied')) });
    holder.replaceChildren(
      h('p', { class: 'muted' }, t('invite.text')),
      h(
        'div',
        { class: 'invite-main' },
        invite.reach !== 'local' && h('figure', { class: 'qr' }, h('img', { alt: '', src: `data:image/svg+xml;utf8,${encodeURIComponent(invite.qrSvg)}` }), h('figcaption', { class: 'muted' }, t('invite.qr'))),
        h('div', { class: 'invite-code' }, h('label', { for: 'invite-code' }, t('invite.code')), h('textarea', { id: 'invite-code', class: 'mono', dir: 'ltr', readonly: true, rows: 4, value: invite.code, onfocus: (e) => e.target.select() }), copy)
      ),
      h('div', { class: `reach ${invite.reach}` }, icon(invite.reach === 'internet' ? 'check' : 'warn'), h('div', {}, h('strong', {}, t(`reach.${invite.reach}`)), h('p', { class: 'muted' }, t(`reach.${invite.reach}.text`)))),
      tunnel.el,
      h('div', { class: 'invite-renew' }, h('p', { class: 'muted' }, t('invite.renewHint')), button(t('invite.renew'), { kind: 'small', iconName: 'refresh', onclick: renew }))
    );
    if (first) copy.focus({ focusVisible: false });
  }
  await draw();
}
