(() => {
  const I18N = {
    ar: {
      landing_desc: 'غرفة العمليات المشتركة بين Antigravity و Claude Code — بدون API، باشتراكاتكم الرسمية فقط.',
      create_room: 'إنشاء غرفة جديدة',
      room_name: 'اسم الغرفة',
      mode_label: 'الوضع',
      budget_label: 'ميزانية التبادلات',
      btn_create: 'إنشاء ودخول الغرفة',
      join_room: 'دخول غرفة موجودة',
      room_code: 'كود الغرفة',
      room_token: 'رمز الغرفة (Token)',
      btn_join: 'دخول',
      credit_guard: 'حارس الكريدت',
      pause: 'إيقاف',
      resume: 'استئناف',
      connect: 'إعداد الربط',
      leave: 'خروج',
      agents_title: 'الوكلاء المتصلون',
      locks_title: 'الملفات المحجوزة',
      artifacts_title: 'المرفقات (Artifacts)',
      chat_title: 'النقاش الحي',
      send: 'إرسال',
      tasks_title: 'لوحة المهام (DAG)',
      add_task: '+ إضافة',
      setup_title: 'ربط Antigravity و Claude Code بهذه الغرفة',
      no_agents: 'لا يوجد وكلاء متصلون بعد.',
      no_locks: 'لا توجد ملفات محجوزة.',
      no_artifacts: 'لا توجد مرفقات.',
      no_tasks: 'لا توجد مهام بعد.',
      no_messages: 'ابدأ بإرسال توجيه بشري أو ربط الوكلاء.',
      release: 'فك القفل',
      active: 'نشطة',
      paused: 'متوقفة مؤقتًا',
      awaiting_approval: 'بانتظار موافقتك',
      stopped: 'إيقاف طارئ',
      online: 'متصل',
      offline: 'غير متصل',
      exclusive: 'حجز كامل',
      shared: 'حجز مشترك',
      proposal: 'اقتراح خطة',
      decision: 'قرار معتمد',
      question: 'سؤال',
      handoff: 'تسليم كود',
      review: 'مراجعة',
      blocker: 'تنبيه',
      status: 'تحديث',
      human_directive: 'توجيه',
      backlog: 'بانتظار',
      ready: 'جاهزة',
      claimed: 'قيد التنفيذ',
      in_review: 'تحت المراجعة',
      changes_requested: 'تعديل مطلوب',
      done: 'مكتملة',
      waits_for: 'تنتظر',
      used_of: 'من',
      minutes: 'د',
      everyone: 'للجميع',
      copy: 'نسخ',
      copied: 'تم النسخ',
      mode_plan: 'التخطيط المشترك (Plan)',
      mode_divide: 'تقسيم المهام (Divide & Conquer)',
      mode_critic: 'بناء ومراجعة (Builder + Critic)',
      mode_dag: 'مراحل متسلسلة (DAG)',
      ph_room: 'مثال: صفحة الدخول ولوحة التحكم',
      ph_search: 'ابحث في الرسائل...',
      ph_directive: 'اكتب توجيهًا يصل للوكلاء فورًا...',
      ph_task: 'عنوان مهمة جديدة...',
      ph_deps: 'تنتظر: T1, T2',
      connection: 'حالة الاتصال',
      add_turns: 'إضافة 5 تبادلات',
      other_lang: 'Switch to English',
      clear_search: 'مسح البحث',
      recipient: 'المستلم',
      close: 'إغلاق',
      stop_alert: 'تم تفعيل الإيقاف الطارئ لجميع الوكلاء.',
      need_code: 'أدخل كود الغرفة ورمزها.',
      need_operator: 'دخولك للمشاهدة فقط. التحكم بالغرفة عند المضيف.',
      no_hub: 'تعذر الوصول إلى الخادم. تأكد أن جهاز المضيف يعمل.',
    },
    en: {
      landing_desc: 'Shared War Room for Antigravity and Claude Code — zero API keys, subscription-first.',
      create_room: 'Create a Room',
      room_name: 'Room Name',
      mode_label: 'Mode',
      budget_label: 'Turn Budget',
      btn_create: 'Create & Enter',
      join_room: 'Join Existing Room',
      room_code: 'Room Code',
      room_token: 'Room Token',
      btn_join: 'Join',
      credit_guard: 'Credit Guard',
      pause: 'Pause',
      resume: 'Resume',
      connect: 'Connect',
      leave: 'Leave',
      agents_title: 'Connected Agents',
      locks_title: 'Active File Locks',
      artifacts_title: 'Artifacts',
      chat_title: 'Live Discussion',
      send: 'Send',
      tasks_title: 'Task Board (DAG)',
      add_task: '+ Add',
      setup_title: 'Connect Antigravity & Claude Code',
      no_agents: 'No agents joined yet.',
      no_locks: 'No active file locks.',
      no_artifacts: 'No artifacts yet.',
      no_tasks: 'No tasks yet.',
      no_messages: 'Send a human directive or connect agents to begin.',
      release: 'Release',
      active: 'Active',
      paused: 'Paused',
      awaiting_approval: 'Needs your approval',
      stopped: 'Emergency stop',
      online: 'online',
      offline: 'offline',
      exclusive: 'exclusive',
      shared: 'shared',
      proposal: 'Proposal',
      decision: 'Decision',
      question: 'Question',
      handoff: 'Handoff',
      review: 'Review',
      blocker: 'Blocker',
      status: 'Status',
      human_directive: 'Directive',
      backlog: 'Blocked',
      ready: 'Ready',
      claimed: 'In progress',
      in_review: 'In review',
      changes_requested: 'Needs edits',
      done: 'Done',
      waits_for: 'Waits for',
      used_of: '/',
      minutes: 'm',
      everyone: 'Everyone',
      copy: 'Copy',
      copied: 'Copied',
      mode_plan: 'Joint planning (Plan)',
      mode_divide: 'Split the tasks (Divide & Conquer)',
      mode_critic: 'Build and review (Builder + Critic)',
      mode_dag: 'Ordered stages (DAG)',
      ph_room: 'Example: login page and dashboard',
      ph_search: 'Search messages...',
      ph_directive: 'Write a directive that reaches the agents at once...',
      ph_task: 'New task title...',
      ph_deps: 'Waits for: T1, T2',
      connection: 'Connection',
      add_turns: 'Add 5 turns',
      other_lang: 'التبديل إلى العربية',
      clear_search: 'Clear search',
      recipient: 'Recipient',
      close: 'Close',
      stop_alert: 'Emergency stop is on for all agents.',
      need_code: 'Enter the room code and its token.',
      need_operator: 'You are viewing only. The host controls this room.',
      no_hub: 'The hub cannot be reached. Check that the host computer is on.',
    },
  };

  const state = {
    lang: localStorage.getItem('meshdev_lang') || 'ar',
    roomCode: '',
    token: '',
    operatorToken: '',
    room: null,
    agents: [],
    messages: [],
    tasks: [],
    locks: [],
    artifacts: [],
    searchResults: null,
    ws: null,
    reconnectTimer: null,
  };

  // The full history stays in the hub and can be searched.
  const MAX_MESSAGES = 400;

  const $ = (id) => document.getElementById(id);

  function t(key) {
    return (I18N[state.lang] && I18N[state.lang][key]) || key;
  }

  function applyLang() {
    document.documentElement.lang = state.lang;
    document.documentElement.dir = state.lang === 'ar' ? 'rtl' : 'ltr';
    $('btn-lang').textContent = state.lang === 'ar' ? 'EN' : 'AR';
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const k = el.getAttribute('data-i18n');
      if (k) el.textContent = t(k);
    });
    document.querySelectorAll('[data-i18n-ph]').forEach((el) => (el.placeholder = t(el.getAttribute('data-i18n-ph'))));
    document.querySelectorAll('[data-i18n-title]').forEach((el) => {
      el.title = t(el.getAttribute('data-i18n-title'));
      el.setAttribute('aria-label', el.title);
    });
    document.querySelectorAll('[data-i18n-label]').forEach((el) => el.setAttribute('aria-label', t(el.getAttribute('data-i18n-label'))));
    updatePauseButton();
    renderAll();
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showAuthError(msg) {
    const el = $('auth-error');
    el.textContent = msg;
    el.classList.toggle('hidden', !msg);
  }

  function activeAuthToken() {
    return state.operatorToken || state.token;
  }

  async function api(path, options = {}) {
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    const tok = activeAuthToken();
    if (tok) headers.Authorization = `Bearer ${tok}`;
    const res = await fetch(path, { ...options, headers }).catch(() => {
      throw new Error(t('no_hub'));
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      // People who joined with the shared room token can read, not control.
      if (res.status === 403 && state.room && !state.operatorToken) throw new Error(t('need_operator'));
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  function saveSession() {
    sessionStorage.setItem('meshdev_room', state.roomCode);
    sessionStorage.setItem('meshdev_token', state.token);
    if (state.operatorToken) sessionStorage.setItem('meshdev_op_token', state.operatorToken);
    else sessionStorage.removeItem('meshdev_op_token');
    localStorage.removeItem('meshdev_room');
    localStorage.removeItem('meshdev_token');
  }

  function clearSession() {
    sessionStorage.removeItem('meshdev_room');
    sessionStorage.removeItem('meshdev_token');
    sessionStorage.removeItem('meshdev_op_token');
    localStorage.removeItem('meshdev_room');
    localStorage.removeItem('meshdev_token');
    state.roomCode = '';
    state.token = '';
    state.operatorToken = '';
    if (state.ws) {
      state.ws.close();
      state.ws = null;
    }
    clearTimeout(state.reconnectTimer);
    $('app').classList.add('hidden');
    $('auth-overlay').classList.remove('hidden');
  }

  function applySnapshot(snap) {
    state.room = snap.room;
    state.agents = snap.agents || [];
    state.messages = (snap.messages || []).slice(-MAX_MESSAGES);
    state.tasks = snap.tasks || [];
    state.locks = snap.locks || [];
    state.artifacts = snap.artifacts || [];
    renderAll();
  }

  function updatePauseButton() {
    if (!state.room) return;
    $('btn-toggle-pause').textContent = state.room.status === 'paused' ? t('resume') : t('pause');
  }

  function renderTopbar() {
    if (!state.room) return;
    $('room-badge').textContent = state.room.code;
    $('mode-select').value = state.room.mode;
    const used = state.room.turnsUsed;
    const budget = Math.max(1, state.room.turnBudget);
    const pct = Math.min(100, Math.round((used / budget) * 100));
    $('budget-text').textContent = `${used} ${t('used_of')} ${state.room.turnBudget}`;
    const bar = $('budget-bar');
    bar.style.width = `${pct}%`;
    bar.classList.toggle('warn', pct >= 80);

    const pill = $('room-status-pill');
    pill.textContent = t(state.room.emergencyStopped ? 'stopped' : state.room.status);
    pill.className = `pill ${state.room.emergencyStopped ? 'awaiting_approval' : state.room.status}`;
    updatePauseButton();
  }

  function renderAgents() {
    $('agents-count').textContent = String(state.agents.length);
    const list = $('agents-list');
    if (state.agents.length === 0) {
      list.innerHTML = `<div class="empty">${escapeHtml(t('no_agents'))}</div>`;
    } else {
      list.innerHTML = state.agents
        .map(
          (a) => `
          <div class="card">
            <div class="card-title-row">
              <strong>${escapeHtml(a.name)}</strong>
              <span class="tag ${a.status === 'online' ? 'online' : ''}">${escapeHtml(t(a.status))}</span>
            </div>
            <div class="muted small">${escapeHtml(a.runtime)} · ${escapeHtml(a.owner)} · ${escapeHtml(a.role)}</div>
            ${a.gitBranch ? `<div class="mono small" style="margin-top:4px;color:var(--accent)">⎇ ${escapeHtml(a.gitBranch)}${a.gitCommit ? ` @ ${escapeHtml(a.gitCommit.slice(0, 7))}` : ''}</div>` : ''}
            ${a.capabilities?.length ? `<div style="margin-top:5px;display:flex;flex-wrap:wrap;gap:4px">${a.capabilities.map((c) => `<span class="tag">${escapeHtml(c)}</span>`).join('')}</div>` : ''}
          </div>`
        )
        .join('');
    }

    // Update target dropdown
    const sel = $('directive-target');
    const prev = sel.value;
    sel.innerHTML =
      `<option value="">${escapeHtml(t('everyone'))}</option>` +
      state.agents.map((a) => `<option value="${escapeHtml(a.agentId)}">${escapeHtml(a.name)}</option>`).join('');
    // The chosen agent may have left the room.
    sel.value = state.agents.some((a) => a.agentId === prev) ? prev : '';
  }

  function formatTtl(expiresAt) {
    const ms = new Date(expiresAt).getTime() - Date.now();
    return `${Math.ceil(ms / 60000)} ${t('minutes')}`;
  }

  function renderLocks() {
    // The hub drops a lock when its time ends, but sends no event for it.
    state.locks = state.locks.filter((l) => new Date(l.expiresAt).getTime() > Date.now());
    $('locks-count').textContent = String(state.locks.length);
    const list = $('locks-list');
    if (state.locks.length === 0) {
      list.innerHTML = `<div class="empty">${escapeHtml(t('no_locks'))}</div>`;
      return;
    }
    list.innerHTML = state.locks
      .map(
        (l) => `
        <div class="card">
          <div class="card-title-row">
            <span class="mono small" style="color:var(--amber)">${escapeHtml(l.pattern)}</span>
            <span class="tag">${escapeHtml(formatTtl(l.expiresAt))}</span>
          </div>
          <div class="muted small" style="margin-top:4px">${escapeHtml(l.agentId)} · ${escapeHtml(t(l.mode))}</div>
          <div style="margin-top:6px">
            <button class="btn sm danger" data-release-lock="${escapeHtml(l.id)}">${escapeHtml(t('release'))}</button>
          </div>
        </div>`
      )
      .join('');

    list.querySelectorAll('[data-release-lock]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const lockId = btn.getAttribute('data-release-lock');
        try {
          await api(`/api/rooms/${encodeURIComponent(state.roomCode)}/locks/${encodeURIComponent(lockId)}`, {
            method: 'DELETE',
          });
        } catch (err) {
          alert(err.message);
        }
      });
    });
  }

  function renderArtifacts() {
    $('artifacts-count').textContent = String(state.artifacts.length);
    const list = $('artifacts-list');
    if (state.artifacts.length === 0) {
      list.innerHTML = `<div class="empty">${escapeHtml(t('no_artifacts'))}</div>`;
      return;
    }
    list.innerHTML = state.artifacts
      .map(
        (a) => `
        <button type="button" class="card" data-artifact-id="${escapeHtml(a.id)}">
          <span class="card-title-row">
            <strong>${escapeHtml(a.title)}</strong>
            <span class="tag">${Math.max(1, Math.round(a.sizeBytes / 1024))}KB</span>
          </span>
          <span class="muted small">${escapeHtml(a.createdBy)} · ${escapeHtml(a.id)}</span>
        </button>`
      )
      .join('');

    list.querySelectorAll('[data-artifact-id]').forEach((el) => {
      el.addEventListener('click', () => openArtifact(el.getAttribute('data-artifact-id')));
    });
  }

  // New messages scroll into view only while the user is reading the end of the chat.
  let followFeed = true;
  $('messages-feed').addEventListener('scroll', (ev) => {
    const feed = ev.currentTarget;
    if (feed.clientHeight && !state.searchResults) followFeed = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
  });

  function renderMessages() {
    const feed = $('messages-feed');
    const readingAt = feed.scrollTop;
    const items = state.searchResults ?? state.messages;
    if (items.length === 0) {
      feed.innerHTML = `<div class="empty">${escapeHtml(t('no_messages'))}</div>`;
      return;
    }
    feed.innerHTML = items
      .map((m) => {
        const time = new Date(m.createdAt).toLocaleTimeString(state.lang === 'ar' ? 'ar-u-nu-latn' : 'en', { hour: '2-digit', minute: '2-digit' });
        const arts = (m.artifactIds || [])
          .map((id) => `<button class="btn sm ghost" data-open-art="${escapeHtml(id)}">📎 ${escapeHtml(id)}</button>`)
          .join('');
        return `
          <div class="msg ${escapeHtml(m.msgType)}">
            <div class="msg-meta">
              <span class="tag ${escapeHtml(m.msgType)}">${escapeHtml(t(m.msgType))}</span>
              <strong>${escapeHtml(m.senderName)}</strong>
              <span class="muted">(${escapeHtml(m.senderOwner)})</span>
              ${m.targetAgent ? `<span class="tag">→ ${escapeHtml(m.targetAgent)}</span>` : ''}
              ${m.taskId ? `<span class="tag">${escapeHtml(m.taskId)}</span>` : ''}
              <span class="muted small" style="margin-inline-start:auto">${escapeHtml(time)}</span>
            </div>
            <div class="msg-body" dir="auto">${escapeHtml(m.body)}</div>
            ${arts ? `<div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap">${arts}</div>` : ''}
          </div>`;
      })
      .join('');

    feed.querySelectorAll('[data-open-art]').forEach((btn) => {
      btn.addEventListener('click', () => openArtifact(btn.getAttribute('data-open-art')));
    });
    if (!state.searchResults) {
      feed.scrollTop = followFeed ? feed.scrollHeight : readingAt;
    }
  }

  function renderTasks() {
    $('tasks-count').textContent = String(state.tasks.length);
    const list = $('tasks-list');
    if (state.tasks.length === 0) {
      list.innerHTML = `<div class="empty">${escapeHtml(t('no_tasks'))}</div>`;
      return;
    }
    list.innerHTML = state.tasks
      .map(
        (tk) => `
        <div class="card">
          <div class="card-title-row">
            <strong><span class="mono" style="color:var(--accent)">${escapeHtml(tk.id)}</span> ${escapeHtml(tk.title)}</strong>
            <span class="tag ${escapeHtml(tk.status)}">${escapeHtml(t(tk.status))}</span>
          </div>
          ${tk.description ? `<div class="muted small" style="margin-top:4px">${escapeHtml(tk.description)}</div>` : ''}
          ${tk.blockedBy?.length ? `<div style="margin-top:5px;display:flex;gap:4px;flex-wrap:wrap">${tk.blockedBy.map((d) => `<span class="tag">${escapeHtml(t('waits_for'))}: ${escapeHtml(d)}</span>`).join('')}</div>` : ''}
          ${tk.assignee ? `<div class="small" style="margin-top:4px">👤 ${escapeHtml(tk.assignee)}</div>` : ''}
          ${tk.branch ? `<div class="mono small" style="margin-top:4px;color:var(--green)">⎇ ${escapeHtml(tk.branch)} @ ${escapeHtml((tk.commitSha || '').slice(0, 7))}</div>` : ''}
          ${tk.testSummary ? `<div class="small muted" style="margin-top:3px">✓ ${escapeHtml(tk.testSummary)}</div>` : ''}
          ${tk.reviewNotes ? `<div class="small" style="margin-top:4px;color:#c7d2fe">📝 ${escapeHtml(tk.reviewer || 'peer')}: ${escapeHtml(tk.reviewNotes)}</div>` : ''}
        </div>`
      )
      .join('');
  }

  function renderAll() {
    renderTopbar();
    renderAgents();
    renderLocks();
    renderArtifacts();
    renderMessages();
    renderTasks();
  }

  async function connectWs() {
    if (state.ws) state.ws.close();
    let ticket;
    try {
      const res = await api(`/api/rooms/${encodeURIComponent(state.roomCode)}/ws-ticket`, {
        method: 'POST',
        body: '{}',
      });
      ticket = res.ticket;
    } catch {
      if (state.roomCode && state.token) {
        clearTimeout(state.reconnectTimer);
        state.reconnectTimer = setTimeout(() => void connectWs(), 2500);
      }
      return;
    }
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${location.host}/ws?room=${encodeURIComponent(state.roomCode)}&ticket=${encodeURIComponent(ticket)}`;
    const ws = new WebSocket(wsUrl);
    state.ws = ws;

    ws.addEventListener('open', () => {
      $('conn-dot').className = 'conn-dot online';
    });

    ws.addEventListener('message', (ev) => {
      if (state.ws !== ws) return;
      let event;
      try {
        event = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (event.type === 'snapshot') {
        applySnapshot(event.payload);
      } else if (event.type === 'room.updated') {
        state.room = event.payload;
        renderTopbar();
      } else if (event.type === 'agent.updated') {
        const idx = state.agents.findIndex((a) => a.agentId === event.payload.agentId);
        if (idx >= 0) state.agents[idx] = event.payload;
        else state.agents.push(event.payload);
        renderAgents();
      } else if (event.type === 'agent.removed') {
        state.agents = state.agents.filter((a) => a.agentId !== event.payload.agentId);
        renderAgents();
      } else if (event.type === 'room.emergency_stop') {
        alert(t('stop_alert'));
      } else if (event.type === 'message.created') {
        if (!state.messages.some((m) => m.id === event.payload.id)) {
          state.messages.push(event.payload);
        }
        state.messages = state.messages.slice(-MAX_MESSAGES);
        renderMessages();
      } else if (event.type === 'task.created' || event.type === 'task.updated') {
        const idx = state.tasks.findIndex((x) => x.id === event.payload.id);
        if (idx >= 0) state.tasks[idx] = event.payload;
        else state.tasks.push(event.payload);
        renderTasks();
      } else if (event.type === 'lock.updated') {
        state.locks = event.payload;
        renderLocks();
      } else if (event.type === 'artifact.created') {
        if (!state.artifacts.some((x) => x.id === event.payload.id)) {
          state.artifacts.unshift(event.payload);
        }
        renderArtifacts();
      }
    });

    ws.addEventListener('close', () => {
      if (state.ws !== ws) return;
      $('conn-dot').className = 'conn-dot offline';
      if (state.roomCode && state.token) {
        clearTimeout(state.reconnectTimer);
        state.reconnectTimer = setTimeout(connectWs, 2500);
      }
    });
  }

  async function enterRoom(roomCode, token, operatorToken = '') {
    state.room = null;
    state.searchResults = null;
    $('search-input').value = '';
    $('btn-clear-search').classList.add('hidden');
    followFeed = true;
    state.roomCode = roomCode.trim().toUpperCase();
    state.token = token.trim();
    state.operatorToken = operatorToken.trim();
    const snap = await api(`/api/rooms/${encodeURIComponent(state.roomCode)}`);
    saveSession();
    showAuthError('');
    $('auth-overlay').classList.add('hidden');
    $('app').classList.remove('hidden');
    applySnapshot(snap);
    connectWs();
  }

  async function openArtifact(artifactId) {
    try {
      const { artifact } = await api(
        `/api/rooms/${encodeURIComponent(state.roomCode)}/artifacts/${encodeURIComponent(artifactId)}`
      );
      $('artifact-modal-title').textContent = artifact.title;
      $('artifact-modal-meta').textContent = `${artifact.id} · ${artifact.createdBy} · ${artifact.mimeType}`;
      $('artifact-modal-content').textContent = artifact.content;
      $('artifact-modal').classList.remove('hidden');
    } catch (err) {
      alert(err.message);
    }
  }

  function openSetupModal() {
    const hubUrl = location.origin;
    $('setup-code').textContent = state.roomCode;
    $('setup-token').textContent = state.token;
    $('setup-url').textContent = hubUrl;

    $('setup-agy-config').textContent = JSON.stringify(
      {
        mcpServers: {
          'meshdev-bridge': {
            command: 'node',
            args: ['<path-to-meshdev>/packages/bridge-antigravity/dist/index.js'],
            env: {
              MESHDEV_HUB_URL: hubUrl,
              MESHDEV_ROOM: state.roomCode,
              MESHDEV_TOKEN: state.token,
              MESHDEV_AGENT_ID: 'antigravity-pc1',
              MESHDEV_AGENT_NAME: 'Antigravity',
              MESHDEV_OWNER: 'you',
            },
          },
        },
      },
      null,
      2
    );

    $('setup-claude-cmd').textContent = [
      `MESHDEV_HUB_URL="${hubUrl}" \\`,
      `MESHDEV_ROOM="${state.roomCode}" \\`,
      `MESHDEV_TOKEN="${state.token}" \\`,
      `MESHDEV_AGENT_ID="claude-pc2" \\`,
      `MESHDEV_OWNER="friend" \\`,
      `claude --channels plugin:meshdev@local`,
    ].join('\n');

    $('setup-http-mcp').textContent = JSON.stringify(
      {
        mcpServers: {
          meshdev: {
            type: 'http',
            url: `${hubUrl}/mcp`,
            headers: {
              Authorization: `Bearer ${state.token}`,
              'x-meshdev-room': state.roomCode,
            },
          },
        },
      },
      null,
      2
    );

    $('setup-modal').classList.remove('hidden');
  }

  // Event bindings
  $('btn-create-room').addEventListener('click', async () => {
    try {
      const name = $('create-name').value.trim() || 'MeshDev Sprint';
      const mode = $('create-mode').value;
      const turnBudget = Number($('create-budget').value || 8);
      const data = await api('/api/rooms', {
        method: 'POST',
        body: JSON.stringify({ name, mode, turnBudget }),
      });
      await enterRoom(data.room.code, data.secret, data.operatorSecret || '');
    } catch (err) {
      showAuthError(err.message);
    }
  });

  $('btn-join-room').addEventListener('click', async () => {
    try {
      const code = $('join-code').value.trim();
      const token = $('join-token').value.trim();
      if (!code || !token) throw new Error(t('need_code'));
      await enterRoom(code, token);
    } catch (err) {
      showAuthError(err.message);
    }
  });

  $('btn-lang').addEventListener('click', () => {
    state.lang = state.lang === 'ar' ? 'en' : 'ar';
    localStorage.setItem('meshdev_lang', state.lang);
    applyLang();
  });

  $('btn-leave').addEventListener('click', clearSession);
  $('btn-open-setup').addEventListener('click', openSetupModal);
  $('btn-close-setup').addEventListener('click', () => $('setup-modal').classList.add('hidden'));
  $('btn-close-artifact').addEventListener('click', () => $('artifact-modal').classList.add('hidden'));

  document.querySelectorAll('.copy-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-copy');
      const text = $(id).textContent || '';
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        // Browsers offer the clipboard API only on https and localhost, not on http://192.168.x.x.
        getSelection().selectAllChildren($(id));
        document.execCommand('copy');
        getSelection().removeAllRanges();
      }
      btn.textContent = t('copied');
      setTimeout(() => (btn.textContent = t('copy')), 1200);
    });
  });

  $('mode-select').addEventListener('change', async (e) => {
    try {
      await api(`/api/rooms/${encodeURIComponent(state.roomCode)}/mode`, {
        method: 'POST',
        body: JSON.stringify({ mode: e.target.value }),
      });
    } catch (err) {
      alert(err.message);
    }
  });

  $('btn-add-budget').addEventListener('click', async () => {
    try {
      await api(`/api/rooms/${encodeURIComponent(state.roomCode)}/budget`, {
        method: 'POST',
        body: JSON.stringify({ delta: 5 }),
      });
    } catch (err) {
      alert(err.message);
    }
  });

  $('btn-toggle-pause').addEventListener('click', async () => {
    if (!state.room) return;
    const action = state.room.status === 'paused' ? 'resume' : 'pause';
    try {
      await api(`/api/rooms/${encodeURIComponent(state.roomCode)}/${action}`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
    } catch (err) {
      alert(err.message);
    }
  });

  $('directive-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = $('directive-input').value.trim();
    if (!body) return;
    const targetAgent = $('directive-target').value || undefined;
    try {
      await api(`/api/rooms/${encodeURIComponent(state.roomCode)}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          senderId: 'human-operator',
          senderName: 'Human',
          senderOwner: 'operator',
          msgType: 'human_directive',
          targetAgent,
          body,
        }),
      });
      $('directive-input').value = '';
    } catch (err) {
      alert(err.message);
    }
  });

  $('task-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = $('task-title').value.trim();
    if (!title) return;
    const blockedBy = $('task-deps')
      .value.split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      await api(`/api/rooms/${encodeURIComponent(state.roomCode)}/tasks`, {
        method: 'POST',
        body: JSON.stringify({ title, blockedBy }),
      });
      $('task-title').value = '';
      $('task-deps').value = '';
    } catch (err) {
      alert(err.message);
    }
  });

  let searchTimer = null;
  $('search-input').addEventListener('input', (e) => {
    const q = e.target.value.trim();
    $('btn-clear-search').classList.toggle('hidden', !q);
    clearTimeout(searchTimer);
    if (!q) {
      state.searchResults = null;
      renderMessages();
      return;
    }
    searchTimer = setTimeout(async () => {
      try {
        const data = await api(
          `/api/rooms/${encodeURIComponent(state.roomCode)}/search?q=${encodeURIComponent(q)}`
        );
        state.searchResults = data.messages || [];
        renderMessages();
      } catch {
        // ignore transient search errors
      }
    }, 250);
  });

  $('btn-clear-search').addEventListener('click', () => {
    $('search-input').value = '';
    $('btn-clear-search').classList.add('hidden');
    state.searchResults = null;
    renderMessages();
  });

  setInterval(renderLocks, 30_000);

  // Boot
  applyLang();
  const savedRoom = sessionStorage.getItem('meshdev_room');
  const savedToken = sessionStorage.getItem('meshdev_token');
  const savedOpToken = sessionStorage.getItem('meshdev_op_token') || '';
  if (savedRoom && savedToken) {
    enterRoom(savedRoom, savedToken, savedOpToken).catch(() => clearSession());
  }
})();
