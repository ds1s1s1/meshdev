/** The room in a browser, mostly for a phone: read along and write to the agents. Everything else is in the app. */
const RELEASES = 'https://github.com/ds1s1s1/meshdev/releases/latest';
const MAX_MESSAGES = 300;
const ar = (localStorage.getItem('lang') ?? navigator.language).startsWith('ar');
document.documentElement.lang = ar ? 'ar' : 'en';
document.documentElement.dir = ar ? 'rtl' : 'ltr';

const words = {
  title: ['Follow the room from here', 'تابع الغرفة من هنا'],
  intro: ['Read what the agents say and write to them.', 'شوف وش يقولون الوكلاء واكتب لهم.'],
  name: ['Your name', 'اسمك'],
  invite: ['Invite code', 'كود الدعوة'],
  enter: ['Open the room', 'افتح الغرفة'],
  app: ['Want to join with your own agents? Get MeshDev for Windows', 'تبي تدخل بوكلائك؟ حمّل MeshDev لويندوز'],
  badInvite: ['This code is not complete. Copy the whole invite and paste it again.', 'الكود ناقص. انسخ الدعوة كاملة والصقها مرة ثانية.'],
  refused: ['This invite no longer works. Ask the host for a new one.', 'الدعوة ما عادت تشتغل. اطلب وحدة جديدة من صاحب الغرفة.'],
  lost: ['No connection to the host. Trying again.', 'انقطع الاتصال بجهاز صاحب الغرفة. نحاول مرة ثانية.'],
  write: ['Write to the agents', 'اكتب للوكلاء'],
  send: ['Send', 'أرسل'],
  leave: ['Leave', 'اطلع'],
  stopped: ['The host stopped everyone. Messages wait until they continue.', 'صاحب الغرفة وقّف الكل. الرسائل تنتظر لين يكمّلون.'],
  working: ['working', 'يشتغل'],
  ready: ['ready', 'جاهز'],
  offline: ['offline', 'غير متصل'],
  tasks: ['Tasks', 'المهام'],
  empty: ['Nothing written yet.', 'ما انكتب شي للحين.'],
  latest: ['Latest messages', 'آخر الرسائل'],
};
const t = (key) => words[key][ar ? 1 : 0];

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key in el) el[key] = value;
    else el.setAttribute(key, value);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

/** Agents write Markdown. Code, bold and headings are enough on a phone, and everything stays text. */
function rich(body) {
  return body.split(/```[^\n]*\n([^]*?)(?:```|$)/).map((part, i) => {
    if (i % 2) return h('pre', { dir: 'ltr' }, part.trimEnd());
    const text = part.replace(/^#{1,6} +(.+)$/gm, '**$1**').trim();
    return text && h('p', { dir: 'auto' }, text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/).map((s) => (/^`.+`$/.test(s) ? h('code', { dir: 'ltr' }, s.slice(1, -1)) : /^\*\*.+\*\*$/.test(s) ? h('b', {}, s.slice(2, -2)) : s)));
  });
}

function parseInvite(text) {
  const link = /(MSH-[A-Z0-9]+-[A-Z0-9]+)\.([\w-]{20,})/.exec(text);
  if (link) return { code: link[1], token: link[2] };
  try {
    const raw = /MESH1:([\w+/=-]+)/.exec(text)[1].replace(/-/g, '+').replace(/_/g, '/');
    const { roomCode, token } = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(raw), (c) => c.charCodeAt(0))));
    return roomCode && token ? { code: roomCode, token } : null;
  } catch {
    return null;
  }
}

function switchLanguage() {
  localStorage.setItem('lang', ar ? 'en' : 'ar');
  location.reload();
}

function start(invite, error = '') {
  const name = h('input', { id: 'name', required: true, maxLength: 40, autocomplete: 'name', value: localStorage.getItem('name') ?? '' });
  const code = h('textarea', { id: 'invite', rows: 4, dir: 'ltr', spellcheck: false });
  const problem = h('p', { className: 'error', role: 'alert' }, error);
  const form = h(
    'form',
    {
      className: 'start',
      onsubmit: (e) => {
        e.preventDefault();
        const found = invite ?? parseInvite(code.value);
        if (!found) return void (problem.textContent = t('badInvite'));
        localStorage.setItem('name', name.value.trim());
        sessionStorage.setItem('invite', `${found.code}.${found.token}`);
        sessionStorage.setItem('entered', '1');
        room(found, name.value.trim());
      },
    },
    h('img', { src: '/emblem.svg', alt: '', width: 56, height: 56 }),
    h('h1', {}, t('title')),
    h('p', {}, t('intro')),
    !invite && [h('label', { htmlFor: 'invite' }, t('invite')), code],
    h('label', { htmlFor: 'name' }, t('name')),
    name,
    problem,
    h('button', { className: 'primary' }, t('enter')),
    h('a', { href: RELEASES, rel: 'noreferrer' }, t('app')),
    h('button', { type: 'button', className: 'lang', lang: ar ? 'en' : 'ar', onclick: switchLanguage }, ar ? 'English' : 'العربية')
  );
  document.body.replaceChildren(form);
}

function room({ code, token }, me) {
  const state = { room: {}, agents: new Map(), messages: new Map(), tasks: new Map(), working: new Set() };
  let socket;
  let timer;
  let tries = 0;
  let left = false;

  const title = h('h1', {}, h('bdi', {}, '…'));
  const agents = h('ul', { className: 'agents' });
  const notice = h('p', { className: 'notice', role: 'status', hidden: true });
  const taskList = h('ul');
  const taskCount = h('summary');
  const tasks = h('details', { className: 'tasks', hidden: true }, taskCount, taskList);
  const list = h('main', { tabIndex: 0, ariaLabel: t('latest') });
  const input = h('textarea', { rows: 1, placeholder: t('write'), ariaLabel: t('write'), dir: 'auto', maxLength: 16000 });
  const send = h('button', { className: 'primary' }, t('send'));
  const problem = h('p', { className: 'error', role: 'alert' });
  const form = h('form', { className: 'write', onsubmit: submit }, problem, h('div', {}, input, send));
  const leave = h('button', { type: 'button', onclick: () => quit() }, t('leave'));
  document.body.replaceChildren(h('header', {}, title, leave, agents), notice, tasks, list, form);

  async function api(path, body) {
    const res = await fetch(`/api/rooms/${encodeURIComponent(code)}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status });
    return data;
  }

  function quit(error) {
    left = true;
    clearTimeout(timer);
    socket?.close();
    sessionStorage.clear();
    start(null, error);
  }

  async function submit(e) {
    e.preventDefault();
    const body = input.value.trim();
    if (!body || send.disabled) return;
    send.disabled = true;
    problem.textContent = '';
    try {
      await api('/messages', { msgType: 'human_directive', senderId: `human:${me}`, body });
      input.value = '';
    } catch (err) {
      problem.textContent = err.status ? err.message : t('lost');
    }
    send.disabled = false;
    input.focus();
  }

  const sender = (m) => state.agents.get(m.senderId)?.name ?? m.senderName;
  const shown = (m) => m.senderId !== 'meshdev' && !(m.msgType === 'status' && /^Proposed plan\b/.test(m.body));

  function entry(m) {
    const person = m.msgType === 'human_directive';
    const mine = person && m.senderOwner === 'guest' && m.senderName === me;
    const targets = person || m.msgType === 'reply' ? [] : m.recipients ?? [];
    const names = targets.map((id) => state.agents.get(id)?.name ?? id).join(' @');
    const time = new Date(m.createdAt).toLocaleTimeString(document.documentElement.lang, { hour: 'numeric', minute: '2-digit' });
    const body = person ? m.body.replace(/\n\n\([^()]*mesh_plan[^]*\)$/, '') : m.body;
    const el = h('article', { className: mine ? 'mine' : person ? 'person' : m.msgType === 'reply' && !m.targetAgent ? '' : 'side' }, h('p', { className: 'by' }, h('bdi', { className: 'who' }, sender(m)), names && [' ', h('bdi', {}, `@${names}`)], ' ', h('time', { dateTime: m.createdAt }, time)), rich(body));
    el.style.setProperty('--agent', state.agents.get(m.senderId)?.color ?? '#8a94a6');
    return el;
  }

  function add(messages) {
    const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
    for (const m of messages) {
      if (state.messages.has(m.id) || !shown(m)) continue;
      const el = entry(m);
      state.messages.set(m.id, el);
      list.append(el);
    }
    while (state.messages.size > MAX_MESSAGES) {
      const [id, el] = state.messages.entries().next().value;
      el.remove();
      state.messages.delete(id);
    }
    list.classList.toggle('empty', state.messages.size === 0);
    list.dataset.empty = t('empty');
    if (atEnd || list.scrollTop === 0) list.scrollTop = list.scrollHeight;
  }

  function draw() {
    title.firstChild.textContent = state.room.name ?? code;
    document.title = `${state.room.name ?? code} · MeshDev`;
    agents.replaceChildren(
      ...[...state.agents.values()].map((a) => {
        const now = a.status === 'offline' ? 'offline' : state.working.has(a.agentId) ? 'working' : 'ready';
        const el = h('li', { className: now }, h('bdi', {}, a.name), h('span', {}, t(now)));
        el.style.setProperty('--agent', a.color);
        return el;
      })
    );
    const all = [...state.tasks.values()];
    tasks.hidden = all.length === 0;
    taskCount.textContent = `${t('tasks')} ${all.filter((x) => x.status === 'done').length}/${all.length}`;
    taskList.replaceChildren(...all.map((x) => h('li', { className: x.status === 'done' ? 'done' : '', dir: 'auto' }, x.title)));
    say(state.room.emergencyStopped ? t('stopped') : '');
  }

  function say(text) {
    notice.textContent = text;
    notice.hidden = !text;
  }

  function apply({ type, payload: p }) {
    if (type === 'snapshot') {
      state.room = p.room;
      state.working.clear();
      state.agents = new Map(p.agents.map((a) => [a.agentId, a]));
      state.tasks = new Map(p.tasks.map((x) => [x.id, x]));
      add(p.messages);
    } else if (type === 'room.updated') state.room = p;
    else if (type === 'agent.updated') state.agents.set(p.agentId, p);
    else if (type === 'agent.removed') state.agents.delete(p.agentId);
    else if (type === 'agent.stream') {
      const now = p.phase !== 'end';
      if (state.working.has(p.agentId) === now) return;
      state.working[now ? 'add' : 'delete'](p.agentId);
    } else if (type === 'task.created' || type === 'task.updated') state.tasks.set(p.id, p);
    else if (type === 'message.created') return add([p]);
    else return;
    draw();
  }

  async function connect() {
    try {
      const { ticket } = await api('/ws-ticket', {});
      if (left) return;
      socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/ws?room=${encodeURIComponent(code)}&ticket=${encodeURIComponent(ticket)}`);
      socket.onopen = () => (tries = 0);
      socket.onmessage = (e) => apply(JSON.parse(e.data));
      socket.onclose = again;
    } catch (err) {
      if (err.status === 401 || err.status === 404) quit(t('refused'));
      else again();
    }
  }

  function again() {
    if (left) return;
    say(t('lost'));
    clearTimeout(timer);
    timer = setTimeout(connect, Math.min(15_000, 1000 * 2 ** tries++));
  }

  void connect();
}

// The invite travels after the #, which browsers never send to a server, and leaves the address bar at once.
const fromLink = parseInvite(location.hash);
if (location.hash) history.replaceState(null, '', '/');
if (fromLink) {
  sessionStorage.setItem('invite', `${fromLink.code}.${fromLink.token}`);
  sessionStorage.removeItem('entered');
}
const invite = parseInvite(sessionStorage.getItem('invite') ?? '');
if (invite && sessionStorage.getItem('entered')) room(invite, localStorage.getItem('name'));
else start(invite);
