import { button, toast } from './dom.js';
import { t } from './i18n.js';
import { errorText } from './words.js';

/** Installs with winget, or opens the download page where there is no winget. The page hears onToolsChanged later. */
export async function install(api, tool, page) {
  const res = await api.installTool(tool);
  if (!res.ok) await api.openExternal(page);
  toast(res.message);
}

/** Finds out whether changes in the project folder can be shown and undone: 'on', 'off', or 'missing' without Git. */
export async function readTracking({ api, store }) {
  const { isRepo } = await api.gitStatus(store.open.projectDir);
  store.setTracking(isRepo ? 'on' : (await api.getTools()).git.installed ? 'off' : 'missing');
}

/** The one step that is left before changes can be undone. */
export function trackingButton(ctx) {
  const { api, store } = ctx;
  const missing = store.tracking === 'missing';
  const btn = button(t(missing ? 'track.install' : 'track.on'), {
    kind: 'primary',
    onclick: async () => {
      btn.disabled = true;
      try {
        if (missing) await install(api, 'git', 'https://git-scm.com/download/win');
        else {
          const res = await api.gitInit(store.open.projectDir);
          toast(res.message, res.ok ? '' : 'bad');
          await readTracking(ctx);
        }
      } catch (err) {
        toast(errorText(err), 'bad');
      }
      btn.disabled = false;
    },
  });
  return btn;
}
