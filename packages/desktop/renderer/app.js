(() => {
  const api = window.meshdev;
  const meta = window.MESH_META;
  const $ = (id) => document.getElementById(id);

  const MUTE_SVG_ON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" /><path d="M15.54 8.46a5 5 0 0 1 0 7.07" /><path d="M19.07 4.93a10 10 0 0 1 0 14.14" /></svg>';
  const MUTE_SVG_OFF = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" /><line x1="23" y1="9" x2="17" y2="15" /><line x1="17" y1="9" x2="23" y2="15" /></svg>';

  const state = {
    config: null,
    lang: 'ar',
    role: null,
    hubUrl: 'http://127.0.0.1:3847',
    roomCode: '',
    token: '',
    operatorToken: '',
    agentToken: '',
    roomName: '',
    projectDir: '',
    owner: '',
    agentId: '',
    squadRole: 'general',
    model: '',
    effort: '',
    port: 3847,
    activeHubPort: null,
    muted: false,
    autoCheckpoint: true,
    savedRooms: [],
    customPrompts: [],
    sysInfo: null,
    tunnelUrl: null,
    room: null,
    agents: [],
    messages: [],
    tasks: [],
    locks: [],
    artifacts: [],
    plans: [],
    decisions: [],
    searchResults: null,
    composerScope: 'team',
    sidePanelOpen: false,
    liveLogText: '',
    busyStartedAt: null,
    busyTimer: null,
    ws: null,
    reconnectTimer: null,
    runnerStatus: { running: false, connected: false, busy: false, queueLength: 0 },
  };

  const t = (key) => meta.t(state.lang, key);
  const isEn = () => state.lang === 'en';

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  let toastTimer = null;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2800);
  }

  function applyLanguage() {
    document.documentElement.lang = state.lang;
    document.documentElement.dir = isEn() ? 'ltr' : 'rtl';
    $('tb-lang-btn').textContent = isEn() ? 'AR' : 'EN';
    updateComposerScopeUI();
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const k = el.getAttribute('data-i18n');
      if (k) el.textContent = t(k);
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      const k = el.getAttribute('data-i18n-placeholder');
      if (k) el.setAttribute('placeholder', t(k));
    });
    updateResumeBannerText();
    renderRunnerStatus(state.runnerStatus);
    renderAll();
  }

  function updateResumeBannerText() {
    if (!state.roomCode || !state.token) return;
    $('resume-title').textContent = isEn()
      ? `Resume room: ${state.roomName || state.roomCode}`
      : `متابعة غرفة: ${state.roomName || state.roomCode}`;
    $('resume-meta').textContent = isEn()
      ? `${state.roomCode} (${state.role === 'host' ? 'Antigravity Host' : 'Claude Code Member'})`
      : `${state.roomCode} (${state.role === 'host' ? 'مضيف Antigravity' : 'عضو Claude Code'})`;
  }

  function showScreen(name) {
    ['screen-welcome', 'screen-host', 'screen-guest', 'screen-studio'].forEach((id) => {
      $(id).classList.toggle('hidden', id !== `screen-${name}`);
    });
    const inStudio = name === 'studio';
    $('tb-room-switcher').classList.toggle('hidden', !inStudio);
    $('tb-live-dot').classList.toggle('hidden', !inStudio);
    $('tb-studio-controls').classList.toggle('hidden', !inStudio);
  }

  function setWizardStep(prefix, step) {
    for (let i = 1; i <= 3; i++) {
      $(`${prefix}-step-${i}`)?.classList.toggle('hidden', i !== step);
      const ind = document.querySelector(`[data-${prefix}-step-ind="${i}"]`);
      if (ind) {
        ind.classList.toggle('active', i === step);
        ind.classList.toggle('done', i < step);
      }
    }
  }

  function authToken() {
    if (state.role === 'host' && state.operatorToken) return state.operatorToken;
    return state.agentToken || state.token;
  }

  async function hubFetch(path, options = {}) {
    const base = state.hubUrl.replace(/\/+$/, '');
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    const tok = authToken();
    if (tok) headers.Authorization = `Bearer ${tok}`;
    const res = await fetch(`${base}${path}`, { ...options, headers, signal: options.signal || AbortSignal.timeout(8000) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  function safeColor(color, fallback = '#5EA6FF') {
    return typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color) ? color : fallback;
  }

  function populateModelPair(modelSel, effortSel, runtime, selectedModel, selectedEffort, opts = {}) {
    const allowAll = Boolean(opts.allowAll);
    const customInput = opts.customInput || null;
    const allEfforts = ['low', 'medium', 'high', 'xhigh', 'max'];
    const models = allowAll ? meta.allModels() : meta.modelsFor(runtime);
    const matchedSpec = models.find((m) => m.id === selectedModel);
    const isCustomSelected = Boolean(allowAll && selectedModel && !matchedSpec);
    const chosenSpec = matchedSpec || models[0];
    const renderOpt = (m) =>
      `<option value="${esc(m.id)}" ${!isCustomSelected && m.id === chosenSpec.id ? 'selected' : ''}>${esc(m.label)}${isEn() ? '' : ` — ${esc(m.labelAr)}`}</option>`;

    if (allowAll) {
      modelSel.innerHTML =
        `<optgroup label="Antigravity">${meta.ANTIGRAVITY_MODELS.map(renderOpt).join('')}</optgroup>` +
        `<optgroup label="Claude Code">${meta.CLAUDE_MODELS.map(renderOpt).join('')}</optgroup>` +
        `<option value="__custom__" ${isCustomSelected ? 'selected' : ''}>${esc(t('custom_model_opt'))}</option>`;
    } else {
      modelSel.innerHTML = models.map(renderOpt).join('');
    }

    if (customInput) {
      customInput.classList.toggle('hidden', !isCustomSelected);
      if (isCustomSelected) customInput.value = selectedModel;
    }

    const effortList = isCustomSelected ? allEfforts : chosenSpec.efforts;
    const defaultEf = isCustomSelected ? 'high' : chosenSpec.defaultEffort;
    const chosenEffort = effortList.includes(selectedEffort) ? selectedEffort : defaultEf;
    effortSel.innerHTML = effortList
      .map((ef) => `<option value="${esc(ef)}" ${ef === chosenEffort ? 'selected' : ''}>${esc(ef)}</option>`)
      .join('');

    modelSel.onchange = () => {
      const pickedCustom = allowAll && modelSel.value === '__custom__';
      if (customInput) customInput.classList.toggle('hidden', !pickedCustom);
      if (pickedCustom) {
        effortSel.innerHTML = allEfforts.map((ef) => `<option value="${esc(ef)}" ${ef === 'high' ? 'selected' : ''}>${esc(ef)}</option>`).join('');
        customInput?.focus();
      } else {
        const next = models.find((m) => m.id === modelSel.value) || models[0];
        effortSel.innerHTML = next.efforts
          .map((ef) => `<option value="${esc(ef)}" ${ef === next.defaultEffort ? 'selected' : ''}>${esc(ef)}</option>`)
          .join('');
      }
      if (opts.onChange) opts.onChange();
    };
    effortSel.onchange = () => {
      if (opts.onChange) opts.onChange();
    };
    if (customInput) {
      customInput.onchange = () => {
        if (opts.onChange) opts.onChange();
      };
    }
  }

  function readSafeModelValue(modelSel, customInput) {
    const raw = modelSel.value === '__custom__' ? (customInput?.value || '').trim() : modelSel.value.trim();
    if (!raw) return '';
    if (!/^[A-Za-z0-9._:/-]+$/.test(raw) || raw.startsWith('-') || raw.length > 64) {
      toast(isEn() ? 'Invalid model ID format.' : 'صيغة اسم النموذج غير صالحة.');
      return null;
    }
    return raw;
  }

  async function syncActiveModelFromComposer() {
    const nextModel = readSafeModelValue($('composer-model'), $('composer-model-custom'));
    if (nextModel === null || !nextModel) return;
    const nextEffort = $('composer-effort').value;
    state.model = nextModel;
    state.effort = nextEffort;
    populateModelPair($('runner-model'), $('runner-effort'), state.role === 'host' ? 'antigravity' : 'claude-code', state.model, state.effort, { allowAll: true });
    await api.saveConfig({ model: state.model, effort: state.effort }).catch(() => {});
    if (state.roomCode && state.agentId) {
      await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/agents/${encodeURIComponent(state.agentId)}/profile`, {
        method: 'POST',
        body: JSON.stringify({ model: state.model, effort: state.effort }),
      }).catch(() => {});
    }
    if (state.runnerStatus?.running && !state.runnerStatus?.busy && state.projectDir) {
      const mode = state.role === 'host' ? 'antigravity' : 'claude';
      renderRunnerStatus(await api.startAgentRunner({
        mode, hubUrl: state.hubUrl, roomCode: state.roomCode, token: authToken(),
        agentId: state.agentId, projectDir: state.projectDir,
        model: state.model, effort: state.effort, autoCheckpoint: state.autoCheckpoint,
      }));
    } else {
      updateChatRunnerBar();
    }
  }

  function populateRoles(sel, selected = 'frontend') {
    sel.innerHTML = meta.SQUAD_ROLES.map(
      (r) => `<option value="${esc(r.id)}" ${r.id === selected ? 'selected' : ''}>${esc(isEn() ? r.en : r.ar)}</option>`
    ).join('');
  }

  function renderChecklist(container, items) {
    container.classList.remove('hidden');
    container.innerHTML = items
      .map((item) => {
        const cls = item.status === 'skipped' ? 'warn' : 'ready';
        const badge =
          item.status === 'created'
            ? isEn() ? 'Created' : 'تم الإنشاء'
            : item.status === 'updated'
              ? isEn() ? 'Updated' : 'تم التحديث'
              : isEn() ? 'Skipped' : 'تخطي';
        return `<div class="check-row"><div><strong>${esc(item.label)}</strong>${item.note ? `<div class="muted small">${esc(item.note)}</div>` : ''}</div><span class="tag ${cls}">${badge}</span></div>`;
      })
      .join('');
  }

  async function renderQrInto(el, text) {
    if (!el || !text) return;
    try {
      el.innerHTML = await api.generateQrSvg(text);
    } catch {
      el.innerHTML = `<div class="muted small" style="color:#333;text-align:center">QR</div>`;
    }
  }

  function updateEnvStrip(sys) {
    if (!sys || !sys.tools) return;
    const map = {
      node: Boolean(sys.tools.node?.installed),
      git: Boolean(sys.tools.git?.installed),
      claude: Boolean(sys.tools.claude?.installed),
      tunnel: Boolean(sys.tools.tailscale?.installed || sys.tools.cloudflared?.installed),
    };
    Object.entries(map).forEach(([k, ok]) => {
      const dot = document.querySelector(`[data-env="${k}"]`);
      if (dot) dot.className = `env-dot ${ok ? 'ok' : 'warn'}`;
    });
  }

  function currentHubPort() {
    if (state.activeHubPort) return state.activeHubPort;
    try {
      const p = Number(new URL(state.hubUrl).port);
      if (p > 0) return p;
    } catch {
      // fallback
    }
    return state.port || 3847;
  }

  function resetRoomTransientState() {
    state.searchResults = null;
    if ($('room-search')) $('room-search').value = '';
    $('btn-clear-search')?.classList.add('hidden');
    window.GitReviewView.lastDiff = null;
    window.GitReviewView.lastStatus = null;
    window.InsightsView.lastInsights = null;
    window.InsightsView.lastDoctor = null;
  }

  function viewCtx() {
    return { state, esc, hubFetch, toast, renderAll, renderQuickChips };
  }

  // --- Titlebar ---
  $('tb-min-btn').addEventListener('click', () => api.minimize());
  $('tb-max-btn').addEventListener('click', () => api.maximize());
  $('tb-close-btn').addEventListener('click', () => api.close());
  $('tb-lang-btn').addEventListener('click', async () => {
    state.lang = isEn() ? 'ar' : 'en';
    await api.saveConfig({ lang: state.lang });
    applyLanguage();
  });
  $('tb-mute-btn').addEventListener('click', async () => {
    state.muted = !state.muted;
    $('tb-mute-btn').innerHTML = state.muted ? MUTE_SVG_OFF : MUTE_SVG_ON;
    $('tb-mute-btn').classList.toggle('muted-on', state.muted);
    await api.saveConfig({ muted: state.muted });
  });
  $('tb-stop-all-btn').addEventListener('click', async () => {
    window.MeshSound.play('stop', state.muted);
    await api.emergencyStopLocal('STOP ALL button');
    if (state.roomCode) {
      await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/emergency-stop`, {
        method: 'POST',
        body: JSON.stringify({ reason: `STOP ALL by ${state.owner || 'operator'}` }),
      }).catch(() => {});
    }
    toast(isEn() ? 'STOP ALL: All local runners stopped!' : 'STOP ALL: تم إيقاف جميع المساعدين فوراً!');
  });

  $('tb-room-switcher').addEventListener('change', async (e) => {
    const code = e.target.value;
    const found = (state.savedRooms || []).find((r) => r.roomCode === code);
    if (!found) return;
    if (state.runnerStatus.running) {
      await api.stopAgentRunner().catch(() => {});
    }
    resetRoomTransientState();
    const cfg = await api.saveConfig({
      hubUrl: found.hubUrl,
      roomCode: found.roomCode,
      token: found.token,
      operatorToken: found.operatorToken || '',
      agentToken: found.agentToken || '',
      roomName: found.roomName || found.roomCode,
      role: found.role,
    });
    state.hubUrl = found.hubUrl;
    state.roomCode = found.roomCode;
    state.token = found.token;
    state.operatorToken = found.operatorToken || '';
    state.agentToken = found.agentToken || '';
    state.roomName = found.roomName || found.roomCode;
    state.role = found.role;
    state.savedRooms = cfg.savedRooms || state.savedRooms;
    await enterStudio();
  });

  // --- Welcome & Interactive Topology ---
  const topoCard = $('hero-topology');
  const hostBtn = $('btn-pick-host');
  const guestBtn = $('btn-pick-guest');
  hostBtn.addEventListener('click', () => startHostWizard());
  guestBtn.addEventListener('click', () => startGuestWizard());
  hostBtn.addEventListener('mouseenter', () => topoCard?.classList.add('highlight-host'));
  hostBtn.addEventListener('mouseleave', () => topoCard?.classList.remove('highlight-host'));
  guestBtn.addEventListener('mouseenter', () => topoCard?.classList.add('highlight-guest'));
  guestBtn.addEventListener('mouseleave', () => topoCard?.classList.remove('highlight-guest'));
  $('btn-resume-last').addEventListener('click', () => enterStudio());
  document.querySelectorAll('[data-go-welcome]').forEach((b) => b.addEventListener('click', () => showScreen('welcome')));

  // --- Host Wizard ---
  async function startHostWizard() {
    state.role = 'host';
    showScreen('host');
    setWizardStep('host', 1);
    $('host-owner').value = state.owner || 'Host';
    $('host-room-name').value = state.roomName || (isEn() ? 'Squad Room' : 'جلسة الفريق');
    populateModelPair($('host-model'), $('host-effort'), 'antigravity', state.model || 'gemini-4-neon', state.effort || 'high');
    try {
      const status = await api.startLocalHub({ port: state.port || 3847, bindAll: true });
      state.activeHubPort = status.port;
      $('host-hub-status').innerHTML = `<span class="led ok"></span><span>${isEn() ? `Hub running locally on port ${status.port}` : `غرفة العمليات شغّالة على جهازك (المنفذ ${status.port})`}</span>`;
      state.sysInfo = await api.detectSystem();
      updateEnvStrip(state.sysInfo);
      renderHostAddressChips(status.port);
    } catch (err) {
      $('host-hub-status').innerHTML = `<span class="led err"></span><span>${isEn() ? 'Failed to start Hub:' : 'تعذر تشغيل الخادم:'} ${esc(err.message)}</span>`;
    }
  }

  function renderHostAddressChips(port = currentHubPort()) {
    const chips = $('host-ip-chips');
    const opts = [];
    if (state.tunnelUrl) opts.push({ label: 'Cloudflare Tunnel', url: state.tunnelUrl });
    for (const ip of state.sysInfo?.tailscaleIps || []) opts.push({ label: `Tailscale (${ip})`, url: `http://${ip}:${port}` });
    for (const ip of state.sysInfo?.lanIps || []) opts.push({ label: `LAN (${ip})`, url: `http://${ip}:${port}` });
    if (opts.length === 0) opts.push({ label: 'Localhost', url: `http://127.0.0.1:${port}` });
    if (!$('host-share-url').value) $('host-share-url').value = opts[0].url;
    chips.innerHTML = opts
      .map((o) => `<button type="button" class="addr-chip ${$('host-share-url').value === o.url ? 'selected' : ''}" data-url="${esc(o.url)}">${esc(o.label)}</button>`)
      .join('');
    chips.querySelectorAll('.addr-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        $('host-share-url').value = btn.getAttribute('data-url');
        chips.querySelectorAll('.addr-chip').forEach((c) => c.classList.remove('selected'));
        btn.classList.add('selected');
        void refreshHostInvitePreview();
      });
    });
  }

  async function refreshHostInvitePreview() {
    if (!state.roomCode || !state.token) return;
    try {
      const url = $('host-share-url').value.trim() || state.hubUrl;
      let code = await api.encodeInvite({ hubUrl: url, roomCode: state.roomCode, token: state.token, roomName: state.roomName });
      $('host-invite-preview').value = code;
      $('host-room-code-tag').textContent = state.roomCode;
      if (code.length > 260) {
        code = await api.encodeInvite({ hubUrl: url, roomCode: state.roomCode, token: state.token });
      }
      void renderQrInto($('host-qr-box'), code);
    } catch {
      $('host-invite-preview').value = '';
    }
  }
  $('host-share-url').addEventListener('input', () => void refreshHostInvitePreview());

  $('btn-host-create-room').addEventListener('click', async () => {
    $('host-step1-err').classList.add('hidden');
    try {
      state.owner = $('host-owner').value.trim() || 'Host';
      state.roomName = $('host-room-name').value.trim() || 'MeshDev Room';
      state.model = $('host-model').value;
      state.effort = $('host-effort').value;
      state.squadRole = 'architect';
      state.agentId = meta.slugifyId(state.owner, 'antigravity');
      const created = await api.createRoom({
        name: state.roomName,
        mode: $('host-mode').value,
        turnBudget: Number($('host-budget').value || 15),
      });
      state.roomCode = created.room.code;
      state.token = created.secret;
      state.operatorToken = created.operatorSecret || '';
      state.agentToken = '';
      state.hubUrl = created.hubUrl;
      state.activeHubPort = created.port || state.activeHubPort;
      if (!$('host-share-url').value) {
        const bestIp = state.sysInfo?.tailscaleIps?.[0] || state.sysInfo?.lanIps?.[0] || '127.0.0.1';
        $('host-share-url').value = `http://${bestIp}:${created.port}`;
      }
      const cfg = await api.saveConfig({
        role: 'host', displayName: state.owner, roomName: state.roomName,
        roomCode: state.roomCode, token: state.token, operatorToken: state.operatorToken, agentToken: '',
        hubUrl: state.hubUrl, agentId: state.agentId, squadRole: state.squadRole, model: state.model, effort: state.effort,
      });
      state.savedRooms = cfg.savedRooms || [];
      await refreshHostInvitePreview();
      setWizardStep('host', 2);
    } catch (err) {
      $('host-step1-err').textContent = err.message;
      $('host-step1-err').classList.remove('hidden');
    }
  });

  $('btn-host-tunnel').addEventListener('click', async () => {
    if (state.tunnelUrl) {
      await api.stopTunnel();
      return;
    }
    if (!state.sysInfo?.tools?.cloudflared?.installed) {
      return toast(isEn() ? 'cloudflared not found — use Tailscale or LAN IP' : 'cloudflared غير مثبت — استخدم Tailscale أو IP الشبكة');
    }
    $('btn-host-tunnel').disabled = true;
    $('btn-host-tunnel').textContent = isEn() ? 'Starting...' : 'جارٍ الإنشاء...';
    await api.startTunnel(currentHubPort());
  });

  $('btn-host-copy-msg').addEventListener('click', async () => {
    const code = $('host-invite-preview').value.trim();
    const msg = isEn()
      ? `Join our MeshDev room "${state.roomName}". Open MeshDev, choose "I use Claude Code", and paste:\n\n${code}`
      : `تعالوا ادخلوا غرفة MeshDev لمشروع "${state.roomName}". افتحوا برنامج MeshDev، اختاروا "أنا على Claude Code"، والصقوا هذي الرسالة:\n\n${code}`;
    await navigator.clipboard.writeText(msg);
    toast(isEn() ? 'Invite message copied!' : 'تم نسخ رسالة الدعوة!');
  });
  $('btn-host-copy-code').addEventListener('click', async () => {
    await navigator.clipboard.writeText($('host-invite-preview').value.trim());
    toast(isEn() ? 'Invite code copied!' : 'تم نسخ الكود!');
  });
  document.querySelectorAll('[data-host-goto]').forEach((b) => b.addEventListener('click', () => setWizardStep('host', Number(b.getAttribute('data-host-goto')))));
  $('btn-host-setup-agy').addEventListener('click', async () => {
    try {
      if (!state.agentToken) await ensureSeatJoined();
      const { results } = await api.setupAntigravityPlugin({
        hubUrl: state.hubUrl, roomCode: state.roomCode, token: state.token, agentToken: state.agentToken || undefined, agentId: state.agentId, owner: state.owner,
      });
      renderChecklist($('host-agy-results'), results);
      toast(isEn() ? 'Antigravity linked!' : 'تم ربط Antigravity!');
    } catch (err) {
      toast(err.message);
    }
  });
  $('btn-host-enter').addEventListener('click', () => enterStudio());

  // --- Guest Wizard ---
  async function startGuestWizard() {
    state.role = 'guest';
    showScreen('guest');
    setWizardStep('guest', 1);
    $('guest-owner').value = state.owner || '';
    populateRoles($('guest-role'), state.squadRole || 'frontend');
    populateModelPair($('guest-model'), $('guest-effort'), 'claude-code', state.model || 'sonnet', state.effort || 'medium');
    if (state.projectDir) {
      $('guest-folder-display').textContent = state.projectDir;
      $('guest-folder-display').classList.remove('muted');
    }
    state.sysInfo = await api.detectSystem();
    updateEnvStrip(state.sysInfo);
    const items = [
      { key: 'claude', label: 'Claude Code', hint: 'https://docs.anthropic.com/en/docs/claude-code' },
      { key: 'git', label: 'Git', hint: 'https://git-scm.com/downloads' },
      { key: 'node', label: 'Node.js', hint: 'https://nodejs.org' },
    ];
    $('guest-sys-list').innerHTML = items
      .map((item) => {
        const ok = Boolean(state.sysInfo?.tools?.[item.key]?.installed);
        return `<div class="sys-item"><span>${esc(item.label)}</span>${ok ? `<span class="tag ready">${isEn() ? 'Installed' : 'مثبت'}</span>` : `<button class="btn sm ghost" data-dl="${esc(item.hint)}">${isEn() ? 'Install' : 'تحميل'}</button>`}</div>`;
      })
      .join('');
    $('guest-sys-list').querySelectorAll('[data-dl]').forEach((b) => b.addEventListener('click', () => api.openExternal(b.getAttribute('data-dl'))));
  }

  $('btn-guest-verify').addEventListener('click', async () => {
    const banner = $('guest-conn-banner');
    banner.classList.add('hidden');
    try {
      const invite = await api.decodeInvite($('guest-invite-input').value.trim());
      state.hubUrl = invite.hubUrl;
      state.roomCode = invite.roomCode;
      state.token = invite.token;
      state.operatorToken = '';
      state.agentToken = '';
      state.roomName = invite.roomName || invite.roomCode;
      state.owner = $('guest-owner').value.trim() || `friend-${Math.floor(Math.random() * 900 + 100)}`;
      state.squadRole = $('guest-role').value || 'frontend';
      state.model = $('guest-model').value;
      state.effort = $('guest-effort').value;
      state.agentId = meta.slugifyId(state.owner, 'claude-code');

      const snap = await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}`);
      state.roomName = snap.room?.name || state.roomName;
      const cfg = await api.saveConfig({
        role: 'guest', hubUrl: state.hubUrl, roomCode: state.roomCode, token: state.token,
        operatorToken: '', agentToken: '',
        roomName: state.roomName, displayName: state.owner, agentId: state.agentId,
        squadRole: state.squadRole, model: state.model, effort: state.effort,
      });
      state.savedRooms = cfg.savedRooms || [];
      banner.className = 'alert ok';
      banner.textContent = isEn()
        ? `Connected to "${state.roomName}" as ${state.owner} (${state.model} · ${state.effort})!`
        : `تم الاتصال بغرفة "${state.roomName}" كـ ${state.owner} (${state.model} · ${state.effort})!`;
      banner.classList.remove('hidden');
      setTimeout(() => setWizardStep('guest', 2), 650);
    } catch (err) {
      banner.className = 'alert err';
      banner.textContent = `${isEn() ? 'Connection failed:' : 'تعذر الاتصال:'} ${err.message}`;
      banner.classList.remove('hidden');
    }
  });

  $('btn-guest-pick-folder').addEventListener('click', async () => {
    const picked = await api.pickProjectFolder();
    if (picked) {
      state.projectDir = picked;
      $('guest-folder-display').textContent = picked;
      $('guest-folder-display').classList.remove('muted');
      await api.saveConfig({ projectDir: picked });
    }
  });
  $('btn-guest-to-step3').addEventListener('click', () => {
    if (!state.projectDir) {
      $('guest-step2-err').textContent = isEn() ? 'Choose a project folder first.' : 'اختر مجلد المشروع أولاً.';
      $('guest-step2-err').classList.remove('hidden');
      return;
    }
    setWizardStep('guest', 3);
  });
  document.querySelectorAll('[data-guest-goto]').forEach((b) => b.addEventListener('click', () => setWizardStep('guest', Number(b.getAttribute('data-guest-goto')))));
  $('btn-guest-setup-claude').addEventListener('click', async () => {
    try {
      if (!state.agentToken) await ensureSeatJoined();
      const { results } = await api.setupClaudeProject({
        projectDir: state.projectDir, hubUrl: state.hubUrl, roomCode: state.roomCode,
        token: state.token, agentToken: state.agentToken || undefined, agentId: state.agentId, owner: state.owner,
        installGitHook: $('guest-git-hook').checked,
      });
      renderChecklist($('guest-setup-results'), results);
      toast(isEn() ? 'Claude Code configured!' : 'تم تجهيز Claude Code!');
    } catch (err) {
      toast(err.message);
    }
  });
  $('btn-guest-enter').addEventListener('click', () => enterStudio());

  // --- Join Seat & Enter Studio ---
  async function ensureSeatJoined() {
    if (!state.roomCode || !state.token || !state.hubUrl) throw new Error('Room connection is incomplete');
    if (!state.agentId) state.agentId = meta.slugifyId(state.owner || state.role, state.role === 'host' ? 'antigravity' : 'claude-code');
    if (!state.model) {
      state.model = state.role === 'host' ? 'gemini-4-neon' : 'sonnet';
      state.effort = state.role === 'host' ? 'high' : 'medium';
    }
    const joined = await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/agents/join`, {
      method: 'POST',
      body: JSON.stringify({
        agentId: state.agentId,
        name: state.owner || (state.role === 'host' ? 'Antigravity' : 'Claude Code'),
        runtime: state.role === 'host' ? 'antigravity' : 'claude-code',
        owner: state.owner || (state.role === 'host' ? 'host' : 'friend'),
        role: state.squadRole || 'general',
        model: state.model,
        effort: state.effort,
      }),
    });
    if (joined?.agentToken) {
      state.agentToken = joined.agentToken;
      const saved = await api.saveConfig({ agentToken: state.agentToken });
      state.savedRooms = saved.savedRooms || state.savedRooms;
    }
    return joined;
  }

  async function enterStudio() {
    if (!state.roomCode || !state.token || !state.hubUrl) return showScreen('welcome');
    try {
      if (state.role === 'host' && /^http:\/\/127\.0\.0\.1:/.test(state.hubUrl)) {
        const hs = await api.getHubStatus();
        if (!hs.running) {
          const started = await api.startLocalHub({ port: currentHubPort(), bindAll: true });
          state.activeHubPort = started.port;
        } else if (hs.port) {
          state.activeHubPort = hs.port;
        }
      }
      try {
        await ensureSeatJoined();
      } catch (joinErr) {
        toast(`${isEn() ? 'Warning: could not register seat:' : 'تنبيه: تعذر تسجيل عضويتك:'} ${joinErr.message}`);
      }

      const snap = await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}`);
      applySnapshot(snap);
      showScreen('studio');
      renderRoomSwitcher();
      populateModelPair($('runner-model'), $('runner-effort'), state.role === 'host' ? 'antigravity' : 'claude-code', state.model, state.effort, { allowAll: true });
      populateModelPair($('composer-model'), $('composer-effort'), state.role === 'host' ? 'antigravity' : 'claude-code', state.model, state.effort, {
        allowAll: true,
        customInput: $('composer-model-custom'),
        onChange: () => void syncActiveModelFromComposer(),
      });
      $('inv-hub-url').value = state.tunnelUrl || state.hubUrl;
      $('inv-project-dir').value = state.projectDir || '';
      void refreshTabInviteCode();
      connectWs();
    } catch (err) {
      toast(`${isEn() ? 'Could not open room:' : 'تعذر فتح الغرفة:'} ${err.message}`);
      showScreen('welcome');
    }
  }

  function renderRoomSwitcher() {
    const sw = $('tb-room-switcher');
    const list = state.savedRooms.length ? state.savedRooms : [{ roomCode: state.roomCode, roomName: state.roomName || state.roomCode }];
    sw.innerHTML = list.map((r) => `<option value="${esc(r.roomCode)}" ${r.roomCode === state.roomCode ? 'selected' : ''}>${esc(r.roomName || r.roomCode)} (${esc(r.roomCode)})</option>`).join('');
  }

  function applySnapshot(snap) {
    state.room = snap.room;
    state.agents = snap.agents || [];
    state.messages = snap.messages || [];
    state.tasks = snap.tasks || [];
    state.locks = snap.locks || [];
    state.artifacts = snap.artifacts || [];
    state.plans = snap.plans || [];
    state.decisions = snap.decisions || [];
    renderAll();
  }

  async function connectWs() {
    clearTimeout(state.reconnectTimer);
    if (state.ws) {
      const old = state.ws;
      state.ws = null;
      old.onclose = null;
      old.close();
    }
    let ticket;
    try {
      const res = await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/ws-ticket`, {
        method: 'POST',
        body: JSON.stringify({ agentId: state.agentId || undefined }),
      });
      ticket = res.ticket;
    } catch {
      if (!$('screen-studio').classList.contains('hidden')) {
        state.reconnectTimer = setTimeout(() => void connectWs(), 2500);
      }
      return;
    }
    const wsBase = state.hubUrl.replace(/\/+$/, '').replace(/^http/i, 'ws');
    const ws = new WebSocket(`${wsBase}/ws?room=${encodeURIComponent(state.roomCode)}&ticket=${encodeURIComponent(ticket)}&agentId=${encodeURIComponent(state.agentId)}`);
    state.ws = ws;
    ws.addEventListener('open', () => $('tb-live-dot').classList.add('online'));
    ws.addEventListener('message', (ev) => {
      let e;
      try { e = JSON.parse(ev.data); } catch { return; }
      if (e.type === 'snapshot') applySnapshot(e.payload);
      else if (e.type === 'room.updated') { state.room = e.payload; renderTopbarAndSquad(); }
      else if (e.type === 'agent.updated') {
        const i = state.agents.findIndex((a) => a.agentId === e.payload.agentId);
        if (i >= 0) state.agents[i] = e.payload; else state.agents.push(e.payload);
        renderTopbarAndSquad();
      } else if (e.type === 'agent.removed') {
        state.agents = state.agents.filter((a) => a.agentId !== e.payload.agentId);
        renderTopbarAndSquad();
      } else if (e.type === 'message.created') {
        if (!state.messages.some((m) => m.id === e.payload.id)) state.messages.push(e.payload);
        renderMessages();
        window.MeshSound.play('ping', state.muted);
      } else if (e.type === 'task.created' || e.type === 'task.updated') {
        const i = state.tasks.findIndex((t) => t.id === e.payload.id);
        if (i >= 0) state.tasks[i] = e.payload; else state.tasks.push(e.payload);
        renderTasks();
        updateSidePanelCount();
        window.GitReviewView.render(viewCtx());
      } else if (e.type === 'lock.updated') { state.locks = e.payload; renderLocks(); updateSidePanelCount(); }
      else if (e.type === 'artifact.created') {
        if (!state.artifacts.some((a) => a.id === e.payload.id)) state.artifacts.unshift(e.payload);
        renderArtifacts();
        updateSidePanelCount();
      } else if (e.type === 'plan.updated') {
        const i = state.plans.findIndex((p) => p.id === e.payload.id);
        if (i >= 0) state.plans[i] = e.payload; else state.plans.unshift(e.payload);
        window.PlanStudioView.render(viewCtx());
        renderGuidance();
      } else if (e.type === 'decision.created') {
        if (!state.decisions.some((d) => d.id === e.payload.id)) state.decisions.unshift(e.payload);
        window.InsightsView.render(viewCtx());
      } else if (e.type === 'room.emergency_stop') {
        window.MeshSound.play('stop', state.muted);
        toast(isEn() ? 'STOP ALL is active!' : 'STOP ALL فعال الآن!');
      } else if (e.type === 'ready.requested') {
        window.MeshSound.play('ok', state.muted);
        toast(isEn() ? 'Lead requested a ready check!' : 'القائد يطلب تأكيد الجاهزية!');
      }
    });
    ws.addEventListener('close', () => {
      if (state.ws !== ws) return;
      $('tb-live-dot').classList.remove('online');
      if (!$('screen-studio').classList.contains('hidden')) state.reconnectTimer = setTimeout(connectWs, 2500);
    });
  }

  function renderGuidance() {
    const el = $('guidance-text');
    if (state.room?.emergencyStopped) el.textContent = t('guide_emergency');
    else if (state.plans.some((p) => p.status === 'proposed')) el.textContent = t('guide_proposed');
    else if (state.tasks.some((tk) => tk.status === 'in_review')) el.textContent = t('guide_review');
    else if (state.tasks.some((tk) => tk.assignee === state.agentId && (tk.status === 'ready' || tk.status === 'claimed'))) el.textContent = t('guide_ready');
    else el.textContent = t('guide_default');
  }

  function renderTopbarAndSquad() {
    if (!state.room) return;
    const pct = Math.min(100, Math.round((state.room.turnsUsed / Math.max(1, state.room.turnBudget)) * 100));
    $('tb-budget-text').textContent = `${state.room.turnsUsed} / ${state.room.turnBudget}`;
    $('tb-budget-fill').style.width = `${pct}%`;
    $('tb-budget-fill').className = `tb-meter-fill ${pct >= 100 ? 'full' : pct >= 75 ? 'warn' : ''}`;
    $('tb-pause-btn').textContent = state.room.status === 'paused' ? t('tb_resume') : t('tb_pause');
    $('approval-banner').classList.toggle('hidden', state.room.status !== 'awaiting_approval');
    $('emergency-banner').classList.toggle('hidden', !state.room.emergencyStopped);
    $('set-mode').value = state.room.mode;
    $('set-eco-mode').checked = Boolean(state.room.ecoMode);
    $('set-gate-exec').checked = state.room.humanGates?.beforeExecute !== false;
    $('set-gate-merge').checked = state.room.humanGates?.beforeMerge !== false;

    const stage = $('squad-stage');
    if (!state.agents.length) {
      stage.innerHTML = `<div class="empty-state">${t('no_agents')}</div>`;
    } else {
      stage.innerHTML = state.agents
        .map((a) => {
          const isMe = a.agentId === state.agentId;
          const coolActive = a.cooldownUntil && new Date(a.cooldownUntil).getTime() > Date.now();
          const roleObj = meta.SQUAD_ROLES.find((r) => r.id === a.role);
          const color = safeColor(a.color);
          const initial = (a.name || '?').trim().slice(0, 1).toUpperCase();
          const isWorking = (isMe && state.runnerStatus.busy) || Boolean(a.activity && a.activity !== 'idle');
          const statusLabel = coolActive ? t('cooldown') : isWorking ? t('status_working') : a.status === 'online' ? t('online') : t('offline');
          return `
            <div class="squad-card ${isWorking ? 'working' : ''}" style="border-inline-start:3px solid ${esc(color)}">
              <span class="squad-avatar" style="background:${esc(color)}">${esc(initial)}</span>
              <div class="squad-card-main">
                <div class="squad-card-top">
                  <span class="squad-name">${esc(a.name)}${a.isLead ? ' ★' : ''}${isMe ? t('you_tag') : ''}</span>
                  <span class="presence-tag ${isWorking || a.status === 'online' ? 'online' : ''}">${esc(statusLabel)}</span>
                </div>
                <div class="squad-meta-row">
                  <span class="tag cobalt">${esc(a.model || 'default')}${a.effort ? ` · ${esc(a.effort)}` : ''}</span>
                  ${isWorking && a.activity && a.activity !== 'idle' ? `<span class="squad-activity-chip">${esc(a.activity)}</span>` : `<span class="muted">${esc(roleObj ? (isEn() ? roleObj.en : roleObj.ar) : a.role)}${a.ready ? ` · ${t('ready_badge')}` : ''}</span>`}
                </div>
              </div>
              ${
                state.role === 'host' && !isMe
                  ? `<div class="squad-card-actions">
                       <button class="mini-btn" data-reassign-from="${esc(a.agentId)}">${t('reassign')}</button>
                       <button class="mini-btn" data-make-lead="${esc(a.agentId)}">${t('make_lead')}</button>
                     </div>`
                  : ''
              }
            </div>`;
        })
        .join('');

      stage.querySelectorAll('[data-reassign-from]').forEach((b) => {
        b.addEventListener('click', async () => {
          const from = b.getAttribute('data-reassign-from');
          await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/agents/${encodeURIComponent(from)}/reassign`, {
            method: 'POST',
            body: JSON.stringify({ toAgentId: null }),
          });
          toast(isEn() ? 'Locks released and tasks returned to ready queue!' : 'تم فك أقفال العضو وإرجاع مهامه للقائمة الجاهزة!');
        });
      });
      stage.querySelectorAll('[data-make-lead]').forEach((b) => {
        b.addEventListener('click', async () => {
          const id = b.getAttribute('data-make-lead');
          await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/agents/${encodeURIComponent(id)}/profile`, {
            method: 'POST',
            body: JSON.stringify({ isLead: true }),
          });
          toast(isEn() ? 'Squad lead updated!' : 'تم تعيين قائد جديد للفريق!');
        });
      });
    }

    const sel = $('composer-target');
    const prev = sel.value;
    sel.innerHTML = `<option value="">${t('to_all')}</option>` + state.agents.map((a) => `<option value="${esc(a.agentId)}">${esc(a.name)}</option>`).join('');
    if (prev && state.agents.some((a) => a.agentId === prev)) {
      sel.value = prev;
    } else if (prev) {
      sel.value = '';
      if (state.composerScope === 'agent') {
        state.composerScope = 'team';
        updateComposerScopeUI();
      }
      toast(isEn() ? 'Selected recipient left the room — switched back to With Team.' : 'المستلم المحدد غادر الغرفة — تم التحويل لوضع «مع خويي».');
    }
    updateSidePanelCount();

    $('set-raw-json').textContent = JSON.stringify(
      { mcpServers: { meshdev: { type: 'http', url: `${state.hubUrl}/mcp`, headers: { Authorization: `Bearer ${state.token}`, 'x-meshdev-room': state.roomCode } } } },
      null,
      2
    );
    renderGuidance();
  }

  function updateComposerScopeUI() {
    document.querySelectorAll('#composer-scope .scope-pill').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-scope') === state.composerScope);
    });
    const sel = $('composer-target');
    if (sel) sel.classList.toggle('hidden', state.composerScope !== 'agent');
    const input = $('composer-input');
    if (input) {
      input.placeholder =
        state.composerScope === 'solo'
          ? t('composer_ph_solo')
          : state.composerScope === 'team'
            ? t('composer_ph_team')
            : t('composer_ph');
    }
  }

  function resizeComposerInput() {
    const el = $('composer-input');
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(200, Math.max(52, el.scrollHeight))}px`;
  }

  function updateSidePanelCount() {
    const badge = $('side-panel-count');
    if (!badge) return;
    badge.textContent = String((state.tasks?.length || 0) + (state.locks?.length || 0) + (state.artifacts?.length || 0));
  }

  function renderQuickChips() {
    const row = $('quick-chips-row');
    row.innerHTML = (state.customPrompts || [])
      .map((p) => `<button type="button" class="qchip" data-qp="${esc(p)}">${esc(p)}</button>`)
      .join('');
    row.querySelectorAll('[data-qp]').forEach((chip) => {
      chip.addEventListener('click', () => {
        $('composer-input').value = chip.getAttribute('data-qp') || '';
        resizeComposerInput();
        $('composer-input').focus();
      });
    });
  }

  function computeDeliveryBadge(m, idx, allItems) {
    if (m.msgType !== 'human_directive' && m.msgType !== 'proposal') return '';
    const targets = m.targetAgent
      ? state.agents.filter((a) => a.agentId === m.targetAgent)
      : state.agents.filter((a) => a.agentId !== m.senderId);
    if (!targets.length) {
      return `<div class="msg-delivery waiting">⏳ ${esc(t('status_no_target'))}</div>`;
    }
    const targetIds = new Set(targets.map((a) => a.agentId));
    const replied = allItems.slice(idx + 1).some((later) => targetIds.has(later.senderId));
    if (replied) {
      return `<div class="msg-delivery replied">✓ ${esc(t('status_replied'))}</div>`;
    }
    const working = targets.filter(
      (a) => (a.agentId === state.agentId && state.runnerStatus.busy) || (a.activity && a.activity !== 'idle')
    );
    if (working.length) {
      return `<div class="msg-delivery working"><span class="typing-dots"><span></span><span></span><span></span></span> ${esc(t('status_working'))}: ${esc(working.map((a) => a.name).join(', '))}</div>`;
    }
    const online = targets.filter((a) => a.status === 'online');
    const offline = targets.filter((a) => a.status !== 'online');
    if (online.length && offline.length) {
      return `<div class="msg-delivery waiting">✓ ${esc(t('status_delivered'))} (${online.length}) · ⏳ ${esc(t('status_waiting_offline'))}: ${esc(offline.map((a) => a.name).join(', '))}</div>`;
    }
    if (online.length) {
      return `<div class="msg-delivery delivered">✓ ${esc(t('status_delivered'))} (${online.length})</div>`;
    }
    return `<div class="msg-delivery waiting">⏳ ${esc(t('status_waiting_offline'))}: ${esc(offline.map((a) => a.name).join(', '))}</div>`;
  }

  function formatElapsed(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
  }

  function renderMessages() {
    const feed = $('room-messages');
    const items = state.searchResults ?? state.messages;
    const workingAgents = state.agents.filter(
      (a) => (a.agentId === state.agentId && state.runnerStatus.busy) || (a.activity && a.activity !== 'idle')
    );
    if (!items.length && !workingAgents.length) {
      feed.innerHTML = state.searchResults
        ? `<div class="empty-state">${t('no_messages')}</div>`
        : `<div class="chat-empty-hero"><h3>${esc(t('chat_empty_title'))}</h3><p>${esc(t('chat_empty_sub'))}</p></div>`;
      return;
    }
    const labels = meta.MSG_LABELS[state.lang] || meta.MSG_LABELS.ar;
    const cardsHtml = items
      .map((m, idx) => {
        const sender = state.agents.find((a) => a.agentId === m.senderId);
        const stripe = m.msgType === 'human_directive' ? '' : `border-inline-start:3px solid ${safeColor(sender?.color)}`;
        const time = new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const arts = (m.artifactIds || []).map((id) => `<button class="btn sm ghost" data-open-art="${esc(id)}">${esc(id)}</button>`).join('');
        const delivery = !state.searchResults ? computeDeliveryBadge(m, idx, items) : '';
        return `
          <article class="msg-card ${esc(m.msgType)}" style="${stripe}">
            <div class="msg-top">
              <span class="tag ${esc(m.msgType)}">${esc(labels[m.msgType] || m.msgType)}</span>
              <strong>${esc(m.senderName)}</strong>
              ${m.model ? `<span class="tag cobalt">${esc(m.model)}${m.effort ? ` · ${esc(m.effort)}` : ''}</span>` : ''}
              ${m.taskId ? `<span class="tag">${esc(m.taskId)}</span>` : ''}
              <span class="muted small" style="margin-inline-start:auto">${esc(time)}</span>
            </div>
            <div class="msg-body" dir="auto">${esc(m.body)}</div>
            ${arts ? `<div class="btn-row" style="margin-top:6px">${arts}</div>` : ''}
            ${delivery}
          </article>`;
      })
      .join('');
    const liveHtml = workingAgents
      .map((a) => {
        const isLocal = a.agentId === state.agentId && state.runnerStatus.busy;
        const elapsed = isLocal && state.busyStartedAt ? ` · ${formatElapsed(Date.now() - state.busyStartedAt)}` : '';
        const detail = isLocal && state.liveLogText ? state.liveLogText : (a.activity && a.activity !== 'idle' ? a.activity : '');
        return `
          <div class="live-turn-card">
            <div class="live-turn-head">
              <span class="typing-dots"><span></span><span></span><span></span></span>
              <span>${esc(a.name)} — ${esc(t('status_working'))}${elapsed}</span>
            </div>
            ${detail ? `<div class="live-turn-sub" dir="auto">${esc(detail)}</div>` : ''}
          </div>`;
      })
      .join('');
    feed.innerHTML = cardsHtml + liveHtml;
    feed.querySelectorAll('[data-open-art]').forEach((b) => b.addEventListener('click', () => openArtifact(b.getAttribute('data-open-art'))));
    if (!state.searchResults) feed.scrollTop = feed.scrollHeight;
  }

  function renderTasks() {
    const list = $('room-tasks');
    if (!state.tasks.length) { list.innerHTML = `<div class="empty-state">${t('no_tasks')}</div>`; return; }
    const labels = meta.TASK_LABELS[state.lang] || meta.TASK_LABELS.ar;
    list.innerHTML = state.tasks
      .map((tk) => {
        const owner = state.agents.find((a) => a.agentId === tk.assignee);
        return `
          <div class="item-card" style="${owner ? `border-inline-start:3px solid ${safeColor(owner.color)}` : ''}">
            <div class="item-head">
              <strong><span class="cobalt-text">${esc(tk.id)}</span> ${esc(tk.title)}</strong>
              <span class="tag ${esc(tk.status)}">${esc(labels[tk.status] || tk.status)}</span>
            </div>
            <div class="btn-row" style="margin-top:4px">
              ${tk.assignee ? `<span class="small muted">${esc(owner?.name || tk.assignee)}</span>` : ''}
              ${tk.assignedModel ? `<span class="tag cobalt">${esc(tk.assignedModel)}${tk.assignedEffort ? ` · ${esc(tk.assignedEffort)}` : ''}</span>` : ''}
            </div>
            ${tk.blockedBy?.length ? `<div class="small muted">${t('waiting_for')}${esc(tk.blockedBy.join(', '))}</div>` : ''}
            ${tk.branch ? `<div class="small mono" style="color:var(--ready)">⎇ ${esc(tk.branch)}</div>` : ''}
          </div>`;
      })
      .join('');
  }

  function renderLocks() {
    $('room-locks-count').textContent = String(state.locks.length);
    const list = $('room-locks');
    if (!state.locks.length) { list.innerHTML = `<div class="empty-state">${t('no_locks')}</div>`; return; }
    list.innerHTML = state.locks
      .map((l) => {
        const owner = state.agents.find((a) => a.agentId === l.agentId);
        const mins = Math.max(0, Math.ceil((new Date(l.expiresAt).getTime() - Date.now()) / 60000));
        return `
          <div class="item-card" style="border-inline-start:3px solid ${safeColor(owner?.color, '#F2B84B')}">
            <div class="item-head"><span class="mono small">${esc(l.pattern)}</span><span class="tag">${mins}m</span></div>
            <div class="item-head" style="margin-top:4px"><span class="muted small">${esc(owner?.name || l.agentId)}</span><button class="btn sm danger" data-unlock="${esc(l.id)}">${t('unlock')}</button></div>
          </div>`;
      })
      .join('');
    list.querySelectorAll('[data-unlock]').forEach((b) => b.addEventListener('click', () => hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/locks/${encodeURIComponent(b.getAttribute('data-unlock'))}`, { method: 'DELETE' })));
  }

  function renderArtifacts() {
    $('room-artifacts-count').textContent = String(state.artifacts.length);
    const list = $('room-artifacts');
    if (!state.artifacts.length) { list.innerHTML = `<div class="empty-state">${t('no_artifacts')}</div>`; return; }
    list.innerHTML = state.artifacts
      .map((a) => `<button class="item-card" style="text-align:start;cursor:pointer;width:100%" data-art="${esc(a.id)}"><div class="item-head"><strong>${esc(a.title)}</strong><span class="tag">${a.mimeType.startsWith('image/') ? 'IMG' : `${Math.max(1, Math.round(a.sizeBytes / 1024))}KB`}</span></div><div class="muted small">${esc(a.createdBy)}</div></button>`)
      .join('');
    list.querySelectorAll('[data-art]').forEach((el) => el.addEventListener('click', () => openArtifact(el.getAttribute('data-art'))));
  }

  async function openArtifact(id) {
    try {
      const { artifact } = await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/artifacts/${encodeURIComponent(id)}`);
      $('art-title').textContent = artifact.title;
      $('art-meta').textContent = `${artifact.createdBy} — ${artifact.mimeType}`;
      if (artifact.mimeType.startsWith('image/')) {
        $('art-image').src = artifact.content;
        $('art-image-wrap').classList.remove('hidden');
        $('art-content').classList.add('hidden');
      } else {
        $('art-image-wrap').classList.add('hidden');
        $('art-content').classList.remove('hidden');
        $('art-content').textContent = artifact.content;
      }
      $('artifact-modal').classList.remove('hidden');
    } catch (err) {
      toast(err.message);
    }
  }

  function renderAll() {
    renderTopbarAndSquad();
    updateComposerScopeUI();
    updateChatRunnerBar();
    renderQuickChips();
    renderMessages();
    renderTasks();
    renderLocks();
    renderArtifacts();
    updateSidePanelCount();
    window.PlanStudioView.render(viewCtx());
    window.GitReviewView.render(viewCtx());
    window.InsightsView.render(viewCtx());
  }

  // --- Image Attachment (Button + Drag & Drop) ---
  async function uploadImageFile(file) {
    const allowedMimes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
    if (!file || !allowedMimes.includes(file.type)) return toast(isEn() ? 'Select a PNG, JPEG, GIF, or WebP image' : 'اختر صورة بصيغة PNG أو JPEG أو GIF أو WebP');
    if (file.size > 900_000) return toast(isEn() ? 'Image too large (max 900KB)' : 'حجم الصورة كبير (الحد 900KB)');
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const { artifact } = await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/artifacts`, {
          method: 'POST',
          body: JSON.stringify({ createdBy: state.agentId || state.owner, title: file.name, mimeType: file.type, content: String(reader.result) }),
        });
        await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/messages`, {
          method: 'POST',
          body: JSON.stringify({
            senderId: state.role === 'host' && state.operatorToken ? (state.agentId || 'human-operator') : state.agentId,
            senderName: state.owner || 'Operator',
            senderOwner: state.owner || 'operator',
            msgType: state.role === 'host' && state.operatorToken ? 'human_directive' : 'status',
            body: isEn() ? `Attached image: ${file.name}` : `أرفقت صورة: ${file.name}`,
            artifactIds: [artifact.id],
          }),
        });
        toast(isEn() ? 'Image sent!' : 'تم إرسال الصورة!');
      } catch (err) {
        toast(err.message);
      }
    };
    reader.readAsDataURL(file);
  }
  $('btn-attach-img').addEventListener('click', () => $('img-file-input').click());
  $('img-file-input').addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    if (f) void uploadImageFile(f);
    e.target.value = '';
  });
  const dropZone = $('chat-drop-zone');
  dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('drag-over'); });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('drag-over');
    const f = e.dataTransfer?.files?.[0];
    if (f) void uploadImageFile(f);
  });

  // --- Navigation Tabs & Controls ---
  document.querySelectorAll('.rail-btn[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.getAttribute('data-tab');
      document.querySelectorAll('.rail-btn[data-tab]').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.tab-view').forEach((v) => v.classList.toggle('hidden', v.id !== `tab-${tab}`));
      if (tab === 'git') void window.GitReviewView.refreshStatus(viewCtx());
      if (tab === 'insights') void window.InsightsView.refresh(viewCtx());
    });
  });

  $('btn-rail-switch').addEventListener('click', async () => {
    clearTimeout(state.reconnectTimer);
    if (state.ws) {
      const old = state.ws;
      state.ws = null;
      old.close();
    }
    if (state.runnerStatus.running) {
      await api.stopAgentRunner().catch(() => {});
    }
    resetRoomTransientState();
    showScreen('welcome');
  });
  $('btn-ready-check').addEventListener('click', () => hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/ready-check`, { method: 'POST', body: '{}' }));
  $('btn-im-ready').addEventListener('click', async () => {
    await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/agents/${encodeURIComponent(state.agentId)}/profile`, {
      method: 'POST',
      body: JSON.stringify({ ready: true }),
    });
    toast(isEn() ? 'Marked as ready!' : 'تم إعلان جاهزيتك!');
  });
  $('tb-pause-btn').addEventListener('click', () => {
    const act = state.room?.status === 'paused' ? 'resume' : 'pause';
    void hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/${act}`, { method: 'POST', body: '{}' });
  });
  $('btn-clear-emergency').addEventListener('click', () => hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/resume`, { method: 'POST', body: '{}' }));
  $('btn-approve-more').addEventListener('click', () => hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/budget`, { method: 'POST', body: JSON.stringify({ delta: 5 }) }));
  $('btn-set-plus5').addEventListener('click', () => hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/budget`, { method: 'POST', body: JSON.stringify({ delta: 5 }) }));

  $('btn-toggle-side').addEventListener('click', () => {
    state.sidePanelOpen = !state.sidePanelOpen;
    $('room-split').classList.toggle('side-collapsed', !state.sidePanelOpen);
    $('btn-toggle-side').setAttribute('aria-expanded', String(state.sidePanelOpen));
  });

  document.querySelectorAll('#composer-scope .scope-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.composerScope = btn.getAttribute('data-scope') || 'team';
      updateComposerScopeUI();
      $('composer-input')?.focus();
    });
  });

  $('composer-input').addEventListener('input', resizeComposerInput);
  $('composer-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      $('composer-form').requestSubmit();
    }
  });

  $('composer-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('composer-input');
    const body = input.value.trim();
    if (!body) return;
    const targetAgent =
      state.composerScope === 'solo'
        ? (state.agentId || undefined)
        : state.composerScope === 'agent'
          ? ($('composer-target').value || undefined)
          : undefined;
    const isOperator = state.role === 'host' && Boolean(state.operatorToken);
    const sendBtn = $('btn-composer-send');
    sendBtn.disabled = true;
    try {
      await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          senderId: isOperator ? 'human-operator' : state.agentId,
          senderName: state.owner || 'Operator',
          senderOwner: state.owner || 'operator',
          msgType: isOperator ? 'human_directive' : 'proposal',
          targetAgent,
          body,
        }),
      });
      input.value = '';
      resizeComposerInput();
      if (state.composerScope === 'solo' && !state.runnerStatus.running) {
        toast(isEn() ? 'Sent to your agent only (start Runner to auto-execute).' : 'أُرسلت لوكيلك فقط (شغّل المساعد للتنفيذ التلقائي).');
      }
    } catch (err) {
      toast(err.message);
    } finally {
      sendBtn.disabled = false;
    }
  });

  let searchTimer = null;
  $('room-search').addEventListener('input', (e) => {
    const q = e.target.value.trim();
    $('btn-clear-search').classList.toggle('hidden', !q);
    clearTimeout(searchTimer);
    if (!q) { state.searchResults = null; renderMessages(); return; }
    searchTimer = setTimeout(async () => {
      const res = await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/search?q=${encodeURIComponent(q)}`);
      state.searchResults = res.messages || [];
      renderMessages();
    }, 220);
  });
  $('btn-clear-search').addEventListener('click', () => { $('room-search').value = ''; $('btn-clear-search').classList.add('hidden'); state.searchResults = null; renderMessages(); });
  $('btn-toggle-task-form').addEventListener('click', () => $('new-task-form').classList.toggle('hidden'));
  $('btn-cancel-task').addEventListener('click', () => $('new-task-form').classList.add('hidden'));
  $('new-task-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = $('new-task-title').value.trim();
    const blockedBy = $('new-task-deps').value.split(',').map((s) => s.trim()).filter(Boolean);
    await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/tasks`, { method: 'POST', body: JSON.stringify({ title, blockedBy }) });
    $('new-task-title').value = ''; $('new-task-deps').value = ''; $('new-task-form').classList.add('hidden');
  });
  $('btn-close-art').addEventListener('click', () => $('artifact-modal').classList.add('hidden'));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('artifact-modal').classList.contains('hidden')) {
      $('artifact-modal').classList.add('hidden');
    }
  });

  // --- Agent Runner Tab + Inline Chat Live Bar ---
  function updateChatRunnerBar() {
    const bar = $('chat-runner-bar');
    if (!bar) return;
    const st = state.runnerStatus || {};
    const led = $('chat-runner-led');
    const txt = $('chat-runner-text');
    const live = $('chat-runner-live');
    const toggle = $('btn-chat-runner-toggle');
    const logBtn = $('btn-chat-runner-log');

    if (st.running && st.busy) {
      const elapsed = state.busyStartedAt ? ` (${formatElapsed(Date.now() - state.busyStartedAt)})` : '';
      bar.className = 'chat-runner-bar busy';
      led.className = 'led ok';
      txt.textContent = `${t('chat_runner_working')}${elapsed}${state.model ? ` · ${state.model}` : ''}`;
      live.textContent = state.liveLogText || '';
      live.classList.toggle('hidden', !state.liveLogText);
      toggle.textContent = t('chat_runner_stop');
      toggle.className = 'btn sm danger';
      logBtn.classList.remove('hidden');
    } else if (st.running && st.connected) {
      bar.className = 'chat-runner-bar ready';
      led.className = 'led ok';
      txt.textContent = `${t('chat_runner_ready')}${state.model ? ` · ${state.model}${state.effort ? ` (${state.effort})` : ''}` : ''}`;
      live.classList.add('hidden');
      toggle.textContent = t('chat_runner_stop');
      toggle.className = 'btn sm ghost';
      logBtn.classList.remove('hidden');
    } else if (st.running) {
      bar.className = 'chat-runner-bar busy';
      led.className = 'led warn';
      txt.textContent = t('chat_runner_connecting');
      live.classList.add('hidden');
      toggle.textContent = t('chat_runner_stop');
      toggle.className = 'btn sm ghost';
      logBtn.classList.remove('hidden');
    } else {
      bar.className = 'chat-runner-bar stopped';
      led.className = 'led warn';
      txt.textContent = t('chat_runner_stopped');
      live.classList.add('hidden');
      toggle.textContent = t('chat_runner_start');
      toggle.className = 'btn sm ready';
      logBtn.classList.add('hidden');
    }
  }

  function renderRunnerStatus(st) {
    const wasBusy = Boolean(state.runnerStatus?.busy);
    state.runnerStatus = st;
    if (st.busy && !wasBusy) {
      state.busyStartedAt = Date.now();
      clearInterval(state.busyTimer);
      state.busyTimer = setInterval(() => {
        updateChatRunnerBar();
        if (!state.searchResults) renderMessages();
      }, 1000);
    } else if (!st.busy && wasBusy) {
      state.busyStartedAt = null;
      clearInterval(state.busyTimer);
      state.busyTimer = null;
    }
    $('runner-led').className = `led ${st.running ? (st.connected ? 'ok' : 'warn') : ''}`;
    $('runner-status-text').textContent = st.running ? (st.busy ? t('runner_busy') : st.connected ? t('runner_connected') : t('runner_connecting')) : t('runner_stopped');
    $('btn-runner-toggle').textContent = st.running ? t('runner_stop') : t('runner_start');
    $('btn-runner-toggle').className = `btn ${st.running ? 'danger' : 'primary'} lg`;
    $('runner-queue-badge').classList.toggle('hidden', !st.queueLength);
    $('runner-queue-badge').textContent = `${isEn() ? 'Queued:' : 'بالانتظار:'} ${st.queueLength}`;
    updateChatRunnerBar();
    renderTopbarAndSquad();
    if (!state.searchResults) renderMessages();
  }

  async function toggleAgentRunner(fromChatBar = false) {
    if (state.runnerStatus.running) {
      renderRunnerStatus(await api.stopAgentRunner());
      return;
    }
    if (!state.projectDir) {
      const picked = await api.pickProjectFolder();
      if (!picked) return toast(isEn() ? 'Pick a project folder first to run agents.' : 'اختر مجلد المشروع أولاً لتشغيل المساعد.');
      state.projectDir = picked;
      $('inv-project-dir').value = picked;
      await api.saveConfig({ projectDir: picked });
    }
    const chosenModel = fromChatBar
      ? readSafeModelValue($('composer-model'), $('composer-model-custom'))
      : readSafeModelValue($('runner-model'), null);
    if (chosenModel === null) return;
    state.model = chosenModel || state.model;
    state.effort = (fromChatBar ? $('composer-effort').value : $('runner-effort').value) || state.effort;
    state.autoCheckpoint = $('runner-auto-cp').checked;
    await api.saveConfig({ model: state.model, effort: state.effort, autoCheckpoint: state.autoCheckpoint });
    await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/agents/${encodeURIComponent(state.agentId)}/profile`, {
      method: 'POST',
      body: JSON.stringify({ model: state.model, effort: state.effort }),
    }).catch(() => {});
    const mode = state.role === 'host' ? 'antigravity' : 'claude';
    renderRunnerStatus(await api.startAgentRunner({
      mode, hubUrl: state.hubUrl, roomCode: state.roomCode, token: authToken(),
      agentId: state.agentId, projectDir: state.projectDir,
      model: state.model, effort: state.effort, autoCheckpoint: state.autoCheckpoint,
    }));
  }

  $('btn-runner-toggle').addEventListener('click', () => void toggleAgentRunner(false));
  $('btn-chat-runner-toggle').addEventListener('click', () => void toggleAgentRunner(true));
  $('btn-chat-runner-log').addEventListener('click', () => {
    document.querySelector('.rail-btn[data-tab="agent"]')?.click();
  });

  $('btn-launch-claude-win').addEventListener('click', async () => {
    if (!state.projectDir) {
      const picked = await api.pickProjectFolder();
      if (!picked) return;
      state.projectDir = picked;
      await api.saveConfig({ projectDir: picked });
    }
    await api.launchClaudeWindow({
      projectDir: state.projectDir, hubUrl: state.hubUrl, roomCode: state.roomCode, token: state.token,
      agentId: state.agentId, owner: state.owner || 'friend',
      model: $('runner-model').value, effort: $('runner-effort').value,
    });
    toast(isEn() ? 'Opened Claude Code window with your model & effort!' : 'تم فتح نافذة Claude Code بالنموذج والـ Effort المحددين!');
  });
  $('btn-clear-logs').addEventListener('click', () => { $('runner-log-feed').innerHTML = ''; });

  // --- Connect & Settings Tab ---
  async function refreshTabInviteCode() {
    if (!state.roomCode || !state.token) return;
    try {
      const url = $('inv-hub-url').value.trim() || state.hubUrl;
      let code = await api.encodeInvite({ hubUrl: url, roomCode: state.roomCode, token: state.token, roomName: state.roomName });
      $('inv-code-box').value = code;
      if (code.length > 260) {
        code = await api.encodeInvite({ hubUrl: url, roomCode: state.roomCode, token: state.token });
      }
      void renderQrInto($('inv-qr-box'), code);
    } catch {
      $('inv-code-box').value = '';
    }
  }
  $('inv-hub-url').addEventListener('input', () => void refreshTabInviteCode());
  $('btn-inv-copy').addEventListener('click', async () => {
    await refreshTabInviteCode();
    await navigator.clipboard.writeText(`${isEn() ? 'Invite to MeshDev room' : 'دعوة لغرفة MeshDev'} ("${state.roomName}"):\n\n${$('inv-code-box').value.trim()}`);
    toast(isEn() ? 'Invite message copied!' : 'تم نسخ رسالة الدعوة!');
  });
  $('btn-inv-tunnel').addEventListener('click', () => {
    if (state.tunnelUrl) return api.stopTunnel();
    if (!state.sysInfo?.tools?.cloudflared?.installed) {
      return toast(isEn() ? 'cloudflared not found — use Tailscale or LAN IP' : 'cloudflared غير مثبت — استخدم Tailscale أو IP الشبكة');
    }
    return api.startTunnel(currentHubPort());
  });
  $('btn-inv-pick-dir').addEventListener('click', async () => {
    const picked = await api.pickProjectFolder();
    if (picked) { state.projectDir = picked; $('inv-project-dir').value = picked; await api.saveConfig({ projectDir: picked }); }
  });
  $('btn-inv-setup-claude').addEventListener('click', async () => {
    if (!state.projectDir) return toast(isEn() ? 'Choose project folder first' : 'اختر مجلد المشروع أولاً');
    try {
      if (!state.agentToken) await ensureSeatJoined();
      const { results } = await api.setupClaudeProject({
        projectDir: state.projectDir, hubUrl: $('inv-hub-url').value.trim() || state.hubUrl,
        roomCode: state.roomCode, token: state.token, agentToken: state.agentToken || undefined, agentId: state.agentId, owner: state.owner, installGitHook: true,
      });
      renderChecklist($('inv-setup-results'), results);
    } catch (err) {
      toast(err.message);
    }
  });
  $('btn-inv-setup-agy').addEventListener('click', async () => {
    try {
      if (!state.agentToken) await ensureSeatJoined();
      const { results } = await api.setupAntigravityPlugin({ hubUrl: state.hubUrl, roomCode: state.roomCode, token: state.token, agentToken: state.agentToken || undefined, agentId: state.agentId, owner: state.owner });
      renderChecklist($('inv-setup-results'), results);
    } catch (err) {
      toast(err.message);
    }
  });
  $('set-mode').addEventListener('change', (e) => hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/mode`, { method: 'POST', body: JSON.stringify({ mode: e.target.value }) }));
  $('set-eco-mode').addEventListener('change', (e) => hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/settings`, { method: 'POST', body: JSON.stringify({ ecoMode: e.target.checked }) }));
  $('set-gate-exec').addEventListener('change', (e) => hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/settings`, { method: 'POST', body: JSON.stringify({ humanGates: { beforeExecute: e.target.checked } }) }));
  $('set-gate-merge').addEventListener('change', (e) => hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/settings`, { method: 'POST', body: JSON.stringify({ humanGates: { beforeMerge: e.target.checked } }) }));
  $('set-advanced').addEventListener('change', async (e) => { $('advanced-panel').classList.toggle('hidden', !e.target.checked); await api.saveConfig({ advancedMode: e.target.checked }); });

  // --- IPC Listeners ---
  api.onAgentLog((entry) => {
    const feed = $('runner-log-feed');
    const div = document.createElement('div');
    div.className = `log-line ${entry.level || 'info'}`;
    div.textContent = `[${new Date(entry.ts || Date.now()).toLocaleTimeString()}] ${entry.text}`;
    feed.appendChild(div);
    while (feed.childElementCount > 500 && feed.firstElementChild) {
      feed.removeChild(feed.firstElementChild);
    }
    feed.scrollTop = feed.scrollHeight;
    if (entry.text) {
      state.liveLogText = String(entry.text).replace(/\s+/g, ' ').slice(0, 140);
      updateChatRunnerBar();
      const liveSub = document.querySelector('#room-messages .live-turn-sub');
      if (liveSub) liveSub.textContent = state.liveLogText;
    }
  });
  api.onAgentStatus((st) => renderRunnerStatus(st));
  api.onTunnelEvent((ev) => {
    if (ev.status === 'ready' && ev.url) {
      state.tunnelUrl = ev.url;
      $('host-share-url').value = ev.url;
      $('inv-hub-url').value = ev.url;
      $('btn-host-tunnel').disabled = false;
      $('btn-host-tunnel').textContent = t('stop_tunnel');
      $('btn-inv-tunnel').textContent = t('stop_tunnel');
      renderHostAddressChips(currentHubPort());
      void refreshHostInvitePreview();
      void refreshTabInviteCode();
      toast(isEn() ? 'Instant URL is ready!' : 'رابط الإنترنت الفوري جاهز!');
    } else if (ev.status === 'stopped') {
      state.tunnelUrl = null;
      if ($('host-share-url').value.includes('trycloudflare.com')) $('host-share-url').value = state.hubUrl;
      if ($('inv-hub-url').value.includes('trycloudflare.com')) $('inv-hub-url').value = state.hubUrl;
      $('btn-host-tunnel').disabled = false;
      $('btn-host-tunnel').textContent = t('host_tunnel_btn');
      $('btn-inv-tunnel').textContent = t('start_tunnel');
      void refreshHostInvitePreview();
      void refreshTabInviteCode();
    }
  });

  // --- Boot ---
  async function boot() {
    const cfg = await api.getConfig();
    state.config = cfg;
    state.lang = cfg.lang || 'ar';
    state.role = cfg.role || null;
    state.hubUrl = cfg.hubUrl || 'http://127.0.0.1:3847';
    state.roomCode = cfg.roomCode || '';
    state.token = cfg.token || '';
    state.operatorToken = cfg.operatorToken || '';
    state.agentToken = cfg.agentToken || '';
    state.roomName = cfg.roomName || '';
    state.projectDir = cfg.projectDir || '';
    state.owner = cfg.displayName || '';
    state.agentId = cfg.agentId || '';
    state.squadRole = cfg.squadRole || 'general';
    state.model = cfg.model || '';
    state.effort = cfg.effort || '';
    state.port = cfg.port || 3847;
    state.muted = Boolean(cfg.muted);
    state.autoCheckpoint = cfg.autoCheckpoint !== false;
    state.savedRooms = cfg.savedRooms || [];
    state.customPrompts = cfg.customPrompts || [];

    $('tb-mute-btn').innerHTML = state.muted ? MUTE_SVG_OFF : MUTE_SVG_ON;
    $('tb-mute-btn').classList.toggle('muted-on', state.muted);
    $('runner-auto-cp').checked = state.autoCheckpoint;
    $('set-advanced').checked = Boolean(cfg.advancedMode);
    $('advanced-panel').classList.toggle('hidden', !cfg.advancedMode);

    if (state.roomCode && state.token) {
      $('resume-card').classList.remove('hidden');
      updateResumeBannerText();
    }

    const runnerSt = await api.getAgentRunnerStatus();
    state.runnerStatus = runnerSt;
    applyLanguage();
    showScreen('welcome');

    // Non-blocking readiness dots for Welcome Hero
    api.detectSystem().then((sys) => {
      state.sysInfo = sys;
      updateEnvStrip(sys);
    }).catch(() => {});
  }
  void boot();
})();
