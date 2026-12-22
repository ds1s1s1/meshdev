import { t, formatTime } from './i18n.js';
import { HubError } from './hub.js';
import { STRINGS } from './strings.js';

const ACTIONS = [
  [/^(?:Edit|MultiEdit|Write|NotebookEdit)(?= |$)/, 'doing.edit'],
  [/^(?:Read|NotebookRead)(?= |$)/, 'doing.read'],
  [/^(?:Glob|Grep|LS)(?= |$)/, 'doing.search'],
  [/^(?:WebSearch|WebFetch|search_web)(?= |$)/, 'doing.web'],
  [/^(?:Task\w*|Agent|Todo\w*|Skill|ToolSearch)(?= |$)/, 'doing.organize'],
  [/^mesh_send$/, 'doing.message'],
  [/^mesh_plan$/, 'doing.plan'],
  [/^mesh_review$/, 'doing.review'],
  [/^mesh_\w+$/, 'doing.room'],
];

/** The end of a path says more than its start. */
export function shortPath(path, max = 34) {
  if (path.length <= max) return path;
  const parts = path.split(/[/\\]/);
  let out = parts.pop();
  while (parts.length && out.length + parts.at(-1).length + 3 < max) out = `${parts.pop()}/${out}`;
  return `…/${out}`;
}

/** Turns the runner's label into a sentence: "Edit src/app.js", a tool name, or a command as it is typed. */
export function describeAction(detail, max = 34) {
  if (!detail) return t('doing.any');
  for (const [pattern, key] of ACTIONS) {
    const verb = pattern.exec(detail);
    if (!verb) continue;
    const what = detail.slice(verb[0].length).trim();
    return what && STRINGS[key] ? t(key, { what: shortPath(what, max) }) : t(`${key}.any`);
  }
  const command = detail.split('\n')[0];
  return t('doing.run', { what: command.length > max ? `${command.slice(0, max - 1)}…` : command });
}

export function streamWords(stream, max) {
  if (stream.phase === 'thinking') return t('state.thinking');
  if (stream.phase === 'writing' || stream.phase === 'end') return t('state.writing');
  if (stream.phase === 'waiting') return t('state.waiting');
  return describeAction(stream.detail, max);
}

/** What an agent is doing right now: `{text, tone}`, tone is one of ok, busy, wait, bad, off. */
export function agentStatus(store, agent) {
  const run = store.runs.get(agent.agentId);
  const mine = store.locals.has(agent.agentId);
  const busy = (text) => ({ text, tone: 'busy' });

  if ([...store.asks.values()].some((a) => a.agentId === agent.agentId)) return { text: t('state.waitingYou'), tone: 'wait' };
  if (run?.error?.code === 'login_required') return { text: t('state.signIn'), tone: 'bad' };
  if (run?.error?.code === 'not_installed') return { text: t('state.notInstalled'), tone: 'bad' };

  const until = run?.cooldownUntil ?? agent.cooldownUntil;
  if (until && new Date(until) > new Date()) return { text: t('state.cooldown', { time: formatTime(until) }), tone: 'wait' };
  if (run?.phase === 'error') return { text: t(run.error?.code === 'hub_unreachable' ? 'state.unreachable' : 'state.crashed'), tone: 'bad' };
  if (mine && run?.phase === 'stopped') return { text: t('state.off'), tone: 'off' };
  if (mine && run?.phase === 'starting') return busy(t('state.starting'));

  const stream = store.streams.get(agent.agentId);
  if (stream && stream.phase !== 'end') {
    return stream.phase === 'waiting' ? { text: t(mine ? 'state.waiting' : 'state.waitingOwner', { name: agent.owner }), tone: 'wait' } : busy(streamWords(stream, 26));
  }
  if (run && ['thinking', 'writing', 'tool', 'waiting'].includes(run.phase)) return busy(streamWords(run, 26));

  if (agent.status === 'offline') {
    return { text: agent.inbox > 0 ? t('state.offlineInbox', { n: agent.inbox }) : t('state.offline'), tone: 'off' };
  }
  if (store.stopped) return { text: t('state.stopped'), tone: 'off' };
  if (agent.inbox > 0) return { text: t('state.inbox', { n: agent.inbox }), tone: 'busy' };
  return { text: t('state.ready'), tone: 'ok' };
}

/** Plain words for anything that can go wrong in a call to the app or to the room. */
export function errorText(err) {
  if (err instanceof HubError) {
    if (err.status === 0) return t('error.unreachable');
    if (err.status === 401) return t('error.expired');
    if (err.status === 403) return t('error.hostOnly');
    return t('error.withDetail', { detail: err.message });
  }
  // Electron puts its own prefix before the message the app wrote for the user.
  const text = String(err?.message ?? err).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');
  return text || t('error.unknown');
}
