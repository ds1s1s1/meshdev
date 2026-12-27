import { avatar, button, confirmDialog, h, icon, iconButton, openDialog, spinner, toast } from './dom.js';
import { counts } from './diff.js';
import { t, formatAgo } from './i18n.js';
import { textDir } from './markdown.js';
import { trackingButton } from './tracking.js';
import { errorText, shortPath } from './words.js';

const GROUPS = [
  ['working', ['claimed', 'changes_requested']],
  ['review', ['in_review']],
  ['waiting', ['ready', 'backlog']],
];

export function createWork(ctx) {
  const { store, hub, api, signal } = ctx;
  const dir = store.open.projectDir;
  let tab = 'tasks';
  let refreshTimer = 0;
  let drawn = '';
  const count = { tasks: h('span', { class: 'count' }), changes: h('span', { class: 'count' }) };
  const pages = { tasks: h('div', { class: 'work-page', role: 'tabpanel', id: 'page-tasks', 'aria-labelledby': 'tab-tasks' }), changes: h('div', { class: 'work-page', role: 'tabpanel', id: 'page-changes', 'aria-labelledby': 'tab-changes', hidden: true }) };
  const tabs = Object.fromEntries(
    ['tasks', 'changes'].map((id) => [id, h('button', { type: 'button', role: 'tab', id: `tab-${id}`, 'aria-controls': `page-${id}`, onclick: () => showTab(id) }, t(`work.${id}`), count[id])])
  );
  const el = h(
    'aside',
    { class: 'work', 'aria-label': t('work.label') },
    h(
      'div',
      { class: 'work-head' },
      h(
        'div',
        {
          class: 'tabs',
          role: 'tablist',
          onkeydown: (e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            showTab(tab === 'tasks' ? 'changes' : 'tasks');
            tabs[tab].focus();
          },
        },
        tabs.tasks,
        tabs.changes
      ),
      iconButton('close', t('work.hide'), () => ctx.toggleWork(false), { class: 'icon-btn work-close' })
    ),
    pages.tasks,
    pages.changes
  );

  function showTab(id) {
    tab = id;
    for (const key of ['tasks', 'changes']) {
      tabs[key].setAttribute('aria-selected', String(key === id));
      tabs[key].tabIndex = key === id ? 0 : -1;
      pages[key].hidden = key !== id;
    }
    if (id === 'changes') void drawChanges();
  }

  const attempt = async (btn, work) => {
    btn.disabled = true;
    try {
      await work();
    } catch (err) {
      toast(errorText(err), 'bad');
    }
    btn.disabled = false;
  };

  // --- Tasks ---

  function reviewActions(task) {
    if (!store.isHost) return null;
    const review = (decision, notes) => hub.post(`/tasks/${encodeURIComponent(task.id)}/review`, { reviewerId: `human:${store.open.ownerName.slice(0, 58)}`, decision, notes });
    const see = button(t('changes.see'), { kind: 'small', onclick: () => (task.branch ? openBranch(task) : ctx.openDiff({ title: t('changes.now'), load: () => api.gitWorkingDiff(dir) })) });
    const ok = button(t('review.approve'), { kind: 'small', onclick: () => attempt(ok, () => review('approved', 'Approved by the user.')) });
    const back = button(t('review.changes'), {
      kind: 'small quiet',
      onclick: () => {
        const note = h('textarea', { rows: 3, dir: 'auto', 'aria-label': t('review.what'), placeholder: t('review.what') });
        const send = button(t('review.send'), {
          kind: 'primary',
          onclick: () => {
            if (!note.value.trim()) return note.focus();
            void attempt(send, async () => {
              await review('changes_requested', note.value.trim());
              close();
            });
          },
        });
        const { close } = openDialog({ title: task.title, closeLabel: t('close'), body: note, actions: [send] });
      },
    });
    return h('div', { class: 'row' }, see, ok, back);
  }

  function taskRow(task) {
    const agent = store.agents.get(task.assignee);
    const waits = task.blockedBy.map((id) => store.tasks.get(id)).filter((x) => x && x.status !== 'done');
    const note = waits.length > 0 ? t('task.after', { title: waits.map((x) => x.title).join(t('list.comma')) }) : task.status === 'changes_requested' ? t('task.sentBack') : null;
    const parts = [
      task.description && h('p', { dir: textDir(task.description) }, task.description),
      task.expectedFiles.length > 0 && h('p', { class: 'mono', dir: 'ltr' }, task.expectedFiles.join('\n')),
      task.testSummary && h('p', { dir: textDir(task.testSummary) }, h('strong', {}, `${t('task.checked')} `), task.testSummary),
      task.reviewNotes && h('p', { dir: textDir(task.reviewNotes) }, h('strong', {}, `${t('task.notes')} `), task.reviewNotes),
    ].filter(Boolean);
    const key = `task-${task.id}`;
    return h(
      'li',
      { class: `task ${task.status}` },
      h(
        'details',
        { 'data-key': key },
        h(
          'summary',
          {},
          agent ? avatar(agent, 24) : h('span', { class: 'avatar all' }, icon('clock', 15)),
          h('span', { class: 'task-text' }, h('span', { class: 'task-title', dir: textDir(task.title) }, task.title), h('span', { class: 'muted' }, note ?? (agent ? h('bdi', {}, agent.name) : t('plan.anyone'))))
        ),
        h('div', { class: 'task-more' }, parts.length > 0 ? parts : h('p', {}, t('task.noMore')))
      ),
      task.status === 'in_review' && reviewActions(task)
    );
  }

  function drawTasks() {
    const now = JSON.stringify([[...store.tasks.values()], store.locks, [...store.agents.values()].map((a) => [a.agentId, a.name, a.color])]);
    if (now === drawn) return;
    drawn = now;
    const focusKey = document.activeElement?.closest('[data-key]')?.dataset.key;
    const open = new Set([...pages.tasks.querySelectorAll('details[open]')].map((d) => d.dataset.key));
    const tasks = [...store.tasks.values()];
    const done = tasks.filter((x) => x.status === 'done').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const section = (id, title, items) => items.length > 0 && h('section', { class: `work-section ${id}` }, h('h2', {}, title), h('ul', {}, items));
    pages.tasks.replaceChildren(
      ...[
        store.locks.length > 0 &&
          section(
            'locks',
            t('work.locks'),
            store.locks.map((l) => {
              const agent = store.agents.get(l.agentId);
              return h('li', { class: 'lock' }, agent && avatar(agent, 20), h('span', { class: 'mono', dir: 'ltr', title: l.pattern }, shortPath(l.pattern, 36)), h('bdi', { class: 'muted' }, agent?.name ?? l.agentId));
            })
          ),
        ...GROUPS.map(([id, states]) => section(id, t(`work.${id}`), tasks.filter((x) => states.includes(x.status)).map(taskRow))),
        done.length > 0 && h('details', { class: 'work-section done', 'data-key': 'done', open: tasks.length === done.length }, h('summary', {}, t('work.done'), h('span', { class: 'count' }, done.length)), h('ul', {}, done.map(taskRow))),
        tasks.length === 0 && h('div', { class: 'work-empty' }, h('strong', {}, t('work.noTasks')), h('p', { class: 'muted' }, t('work.noTasksText'))),
      ].filter(Boolean)
    );
    for (const d of pages.tasks.querySelectorAll('details')) {
      if (open.has(d.dataset.key)) d.open = true;
      if (focusKey && d.dataset.key === focusKey) d.querySelector('summary').focus();
    }
    const left = tasks.length - done.length;
    count.tasks.textContent = left || '';
  }

  // --- Changes in the folder ---

  function openBranch(task) {
    ctx.openDiff({ title: task.title, load: () => api.gitDiff(dir, task.branch) });
  }

  function mergeRow(task) {
    const agent = store.agents.get(task.assignee);
    const merge = button(t('merge.do'), {
      kind: 'small primary',
      iconName: 'branch',
      onclick: () =>
        attempt(merge, async () => {
          const check = await api.gitMerge(dir, task.branch, true);
          if (!check.ok) return toast(check.message, 'bad');
          if (!(await confirmDialog({ title: t('merge.title', { title: task.title }), text: t('merge.text', { branch: task.branch }), yes: t('merge.do'), no: t('cancel') }))) return;
          const res = await api.gitMerge(dir, task.branch);
          toast(res.message, res.ok ? '' : 'bad');
          if (res.ok) await hub.post(`/tasks/${encodeURIComponent(task.id)}/merge`);
          void drawChanges();
        }),
    });
    return h(
      'li',
      { class: 'merge' },
      h('div', { class: 'task-text' }, h('span', { class: 'task-title', dir: textDir(task.title) }, task.title), h('span', { class: 'muted' }, h('bdi', {}, agent?.name ?? ''), ' ', h('bdi', { class: 'mono', dir: 'ltr' }, task.branch))),
      h('div', { class: 'row' }, button(t('changes.see'), { kind: 'small', onclick: () => openBranch(task) }), store.isHost && merge)
    );
  }

  function snapshotRow(snap) {
    const back = button(t('snap.back'), {
      kind: 'small quiet',
      iconName: 'history',
      onclick: () =>
        attempt(back, async () => {
          if (!(await confirmDialog({ title: t('snap.title', { time: formatAgo(snap.at) }), text: t('snap.text'), yes: t('snap.yes'), no: t('cancel'), danger: true }))) return;
          const res = await api.gitRestore(dir, snap.id);
          toast(res.message, res.ok ? '' : 'bad');
          void drawChanges();
        }),
    });
    return h('li', { class: 'snap' }, h('div', { class: 'task-text' }, h('span', { class: 'task-title', dir: 'auto' }, snap.label), h('span', { class: 'muted' }, formatAgo(snap.at))), back);
  }

  function saveDialog() {
    const note = h('input', { type: 'text', dir: 'auto', 'aria-label': t('commit.label'), placeholder: t('commit.label') });
    const save = button(t('commit.do'), {
      kind: 'primary',
      onclick: () => {
        if (!note.value.trim()) return note.focus();
        void attempt(save, async () => {
          const res = await api.gitCommitPush(dir, note.value.trim());
          toast(res.message, res.ok ? '' : 'bad');
          if (res.ok) close();
          void drawChanges();
        });
      },
    });
    const { close } = openDialog({ title: t('commit.title'), closeLabel: t('close'), body: [h('p', { class: 'muted' }, t('commit.text')), note], actions: [save] });
  }

  async function drawChanges() {
    let status;
    let diff;
    let snaps;
    if (!pages.changes.hasChildNodes()) pages.changes.append(h('p', { class: 'work-empty' }, spinner()));
    try {
      status = await api.gitStatus(dir);
      if (status.isRepo) [diff, snaps] = await Promise.all([api.gitWorkingDiff(dir), api.gitSnapshots(dir)]);
    } catch (err) {
      pages.changes.replaceChildren(h('p', { class: 'form-error' }, errorText(err)));
      return;
    }
    if (signal.aborted) return;
    const files = diff?.ok ? diff.files : [];
    count.changes.textContent = files.length || '';
    if (!status.isRepo) {
      pages.changes.replaceChildren(h('div', { class: 'work-empty' }, h('strong', {}, t('track.title')), h('p', { class: 'muted' }, t(store.tracking === 'missing' ? 'track.textMissing' : 'track.text')), trackingButton(ctx)));
      return;
    }
    const see = (path) => ctx.openDiff({ title: t('changes.now'), path, load: () => api.gitWorkingDiff(dir) });
    const ready = [...store.tasks.values()].filter((x) => x.status === 'done' && x.branch && !x.mergedAt);
    const fetchBtn = button(t('changes.fetch'), {
      kind: 'small quiet',
      iconName: 'down',
      onclick: () =>
        attempt(fetchBtn, async () => {
          const res = await api.gitFetch(dir);
          toast(res.message, res.ok ? '' : 'bad');
          void drawChanges();
        }),
    });
    pages.changes.replaceChildren(
      ...[
        h(
          'section',
          { class: 'work-section' },
          h('div', { class: 'section-head' }, h('h2', {}, t('changes.now')), h('bdi', { class: 'branch mono', dir: 'ltr' }, icon('branch', 14), status.branch), iconButton('refresh', t('changes.refresh'), () => drawChanges())),
          !diff.ok
            ? h('p', { class: 'form-error' }, diff.error ?? t('error.unknown'))
            : files.length === 0
              ? h('p', { class: 'muted' }, t('changes.none'))
              : h('ul', { class: 'files' }, files.map((f) => h('li', {}, h('button', { type: 'button', class: 'file-row', title: f.path, onclick: () => see(f.path) }, h('span', { class: 'mono', dir: 'ltr' }, shortPath(f.path, 32)), counts(f))))),
          h('div', { class: 'row' }, files.length > 0 && button(t('changes.save'), { kind: 'small', iconName: 'check', onclick: saveDialog }), status.hasRemote && fetchBtn)
        ),
        ready.length > 0 && h('section', { class: 'work-section' }, h('h2', {}, t('merge.ready')), h('ul', {}, ready.map(mergeRow))),
        h('section', { class: 'work-section' }, h('h2', {}, t('snap.heading')), snaps.length > 0 ? h('ul', {}, snaps.slice(0, 12).map(snapshotRow)) : h('p', { class: 'muted' }, t('snap.none'))),
      ].filter(Boolean)
    );
  }

  /** Agents change files in bursts, so the folder is read again a moment after the last one. */
  function changesSoon() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => void drawChanges(), 1200);
  }

  store.on(['tasks', 'locks', 'agents'], drawTasks, signal);
  store.on(['tasks', 'locks', 'message'], changesSoon, signal);
  store.on('tracking', () => void drawChanges(), signal);
  window.addEventListener('focus', changesSoon, { signal });
  signal.addEventListener('abort', () => clearTimeout(refreshTimer));
  showTab('tasks');
  drawTasks();
  changesSoon();
  return { el, showTab };
}
