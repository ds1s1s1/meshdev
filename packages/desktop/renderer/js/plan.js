import { avatar, button, h, icon } from './dom.js';
import { t, tNodes } from './i18n.js';
import { textDir } from './markdown.js';
import { errorText } from './words.js';

/** Notes being typed, by plan id, so an update from the room does not wipe them. */
const drafts = new Map();

const isDone = (task) => task?.status === 'done';

function sliceState(task) {
  if (!task) return null;
  if (isDone(task)) return h('span', { class: 'step-state ok' }, icon('check', 15), t('task.done'));
  if (task.status === 'in_review') return h('span', { class: 'step-state' }, t('task.review'));
  if (task.status === 'claimed' || task.status === 'changes_requested') return h('span', { class: 'step-state busy' }, t('task.working'));
  return h('span', { class: 'step-state' }, t('task.waiting'));
}

function sliceRow(store, plan, slice, index) {
  const agent = store.agents.get(slice.assignee);
  const after = slice.blockedBy.map((id) => plan.slices.findIndex((s) => s.id === id || s.taskId === id) + 1).filter((n) => n > 0);
  const task = slice.taskId ? store.tasks.get(slice.taskId) : null;
  return h(
    'li',
    { class: `step${isDone(task) ? ' done' : ''}` },
    h('span', { class: 'step-number' }, index + 1),
    h(
      'div',
      { class: 'step-main' },
      h('div', { class: 'step-title', dir: textDir(slice.title) }, slice.title),
      slice.description && h('p', { class: 'step-text', dir: textDir(slice.description) }, slice.description),
      h(
        'div',
        { class: 'step-meta' },
        h('span', { class: 'step-who', vars: agent ? { '--agent': agent.color } : {} }, agent && avatar(agent, 18), h('bdi', {}, agent?.name ?? (slice.assignee || t('plan.anyone')))),
        after.length > 0 && h('span', {}, icon('clock', 15), t('plan.after', { n: after.length, steps: after.join(t('list.comma')) })),
        slice.expectedFiles.length > 0 &&
          h('span', { class: 'files' }, icon('file', 15), h('bdi', { dir: 'ltr', class: 'mono' }, slice.expectedFiles.slice(0, 3).join(', ') + (slice.expectedFiles.length > 3 ? ' …' : '')))
      )
    ),
    sliceState(task)
  );
}

export function planCard({ store, hub }, plan) {
  const tasks = plan.slices.map((s) => store.tasks.get(s.taskId)).filter(Boolean);
  const started = ['approved', 'executing', 'completed'].includes(plan.status);
  const finished = plan.status === 'completed' || (started && tasks.length > 0 && tasks.every(isDone));
  const author = store.agents.get(plan.createdBy);
  const card = h('section', { class: `card plan ${started ? 'started' : ''}`, 'aria-label': t('plan.label') });

  const title = finished ? t('plan.finished') : started ? t('plan.running', { done: tasks.filter(isDone).length, all: plan.slices.length }) : null;
  card.append(
    h(
      'header',
      { class: 'card-head' },
      icon('plan'),
      h(
        'div',
        {},
        h('p', { class: 'card-kicker' }, title ?? (author ? tNodes('plan.proposedBy', { name: h('bdi', {}, author.name) }) : t('plan.proposed'))),
        h('h3', { dir: textDir(plan.title) }, plan.title)
      )
    ),
    h('ol', { class: 'steps' }, plan.slices.map((s, i) => sliceRow(store, plan, s, i)))
  );
  if (started) return card;

  if (plan.status === 'planning') {
    card.append(h('p', { class: 'card-note' }, t('plan.waitingNew')));
    return card;
  }
  if (!store.isHost) {
    card.append(h('p', { class: 'card-note' }, t('plan.hostApproves')));
    return card;
  }

  const problem = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const run = async (btn, work) => {
    btn.disabled = true;
    problem.hidden = true;
    try {
      await work();
    } catch (err) {
      problem.textContent = errorText(err);
      problem.hidden = false;
      btn.disabled = false;
    }
  };

  const approve = button(t('plan.approve'), {
    kind: 'primary',
    iconName: 'play',
    onclick: () =>
      run(approve, async () => {
        const path = `/plans/${encodeURIComponent(plan.id)}`;
        await hub.post(`${path}/approve`, { authorName: store.open.ownerName });
        await hub.post(`${path}/execute`);
      }),
  });
  const note = h('textarea', { rows: 2, dir: 'auto', 'aria-label': t('plan.changePlaceholder'), placeholder: t('plan.changePlaceholder'), value: drafts.get(plan.id) ?? '' });
  note.addEventListener('input', () => drafts.set(plan.id, note.value));
  const send = button(t('plan.sendChange'), {
    kind: 'primary',
    onclick: () =>
      run(send, async () => {
        if (!note.value.trim()) return note.focus(), void (send.disabled = false);
        await hub.post(`/plans/${encodeURIComponent(plan.id)}/revise`, { note: note.value.trim(), authorName: store.open.ownerName });
        drafts.delete(plan.id);
      }),
  });
  const form = h('div', { class: 'change-form', hidden: !drafts.get(plan.id) }, note, h('div', { class: 'row' }, send));
  const change = button(t('plan.change'), {
    onclick: () => {
      form.hidden = !form.hidden;
      if (!form.hidden) note.focus();
    },
  });
  card.append(h('footer', { class: 'card-actions' }, approve, change), form, problem);
  return card;
}
