window.InsightsView = {
  lastDoctor: null,
  lastInsights: null,

  async refresh(ctx) {
    if (!ctx.state.roomCode) return;
    try {
      this.lastInsights = await ctx.hubFetch(`/api/rooms/${encodeURIComponent(ctx.state.roomCode)}/insights`);
      this.render(ctx);
    } catch {
      // ignore
    }
  },

  render(ctx) {
    const { state, esc, hubFetch, toast } = ctx;
    const root = document.getElementById('tab-insights');
    if (!root) return;
    const isEn = state.lang === 'en';
    const ins = this.lastInsights;
    const decisions = state.decisions || [];
    const statusLabel = (s) => (isEn ? { ok: 'OK', warn: 'Check', fail: 'Problem' } : { ok: 'سليم', warn: 'تنبيه', fail: 'مشكلة' })[s] || esc(s);
    const roleLabel = (id) => window.MESH_META.SQUAD_ROLES.find((r) => r.id === id)?.[isEn ? 'en' : 'ar'] || id;

    const memberRows = ins?.byMember?.length
      ? ins.byMember
          .map(
            (m) => `
            <div class="check-row">
              <div>
                <strong>${esc(m.name)}</strong> <span class="tag">${esc(roleLabel(m.role))}</span>
                <div class="muted small">${esc(m.model)} · ${esc(m.effort)}</div>
              </div>
              <div class="btn-row small">
                <span class="tag cobalt">${esc(m.turnsUsed)} ${isEn ? 'turns' : 'ردود'}</span>
                <span class="tag ready">${esc(m.tasksDone)} ${isEn ? 'done' : 'مهام'}</span>
                <span class="tag review">${esc(m.reviewsDone)} ${isEn ? 'reviews' : 'مراجعات'}</span>
              </div>
            </div>`
          )
          .join('')
      : `<div class="empty-state">${isEn ? 'No session metrics yet.' : 'لا توجد إحصائيات بعد.'}</div>`;

    const decisionItems = decisions.length
      ? decisions
          .map(
            (d) => `
            <div class="item-card">
              <div class="item-head">
                <strong>${esc(d.title)}</strong>
                <span class="tag">${esc(d.authorName)}</span>
              </div>
              <div class="muted small" style="white-space:pre-wrap;margin-top:4px">${esc(d.body)}</div>
            </div>`
          )
          .join('')
      : `<div class="empty-state">${isEn ? 'Approved plans and decision messages are archived here automatically as project memory.' : 'أي خطة معتمدة أو رسالة قرار تُحفظ هنا تلقائياً كذاكرة للمشروع.'}</div>`;

    const doctorHtml = this.lastDoctor
      ? `<div class="checklist" style="margin-top:10px">
          ${this.lastDoctor.checks
            .map(
              (c) => `
              <div class="check-row">
                <div>
                  <strong>${esc(isEn && c.labelEn ? c.labelEn : c.labelAr || c.label)}</strong>
                  <div class="muted small">${esc(c.detail)} ${!isEn && c.fixAr ? `— ${esc(c.fixAr)}` : isEn && c.fixEn ? `— ${esc(c.fixEn)}` : ''}</div>
                </div>
                <span class="tag ${c.status === 'ok' ? 'ready' : c.status === 'warn' ? 'warn' : 'err'}">${statusLabel(c.status)}</span>
              </div>`
            )
            .join('')}
        </div>`
      : '';

    ctx.setHtml(root, `
      <div class="page-head">
        <div class="item-head">
          <div>
            <h1>${isEn ? 'Memory, Reports & Connection Doctor' : 'الذاكرة، التقارير، وطبيب الاتصال'}</h1>
            <p class="muted">${isEn ? 'Architectural decisions, per-seat usage insights, Markdown/HTML exports, and one-click diagnostics.' : 'سجل القرارات، إحصائيات كل عضو ونموذج، تصدير التقرير، وتشخيص أي مشكلة بضغطة زر.'}</p>
          </div>
          <div class="btn-row">
            <button class="btn sm" id="ins-export-md">${isEn ? 'Export Markdown' : 'تصدير Markdown'}</button>
            <button class="btn sm primary" id="ins-export-html">${isEn ? 'Export HTML' : 'تصدير HTML'}</button>
          </div>
        </div>
      </div>

      <div class="two-col-cards">
        <div class="inset-card">
          <div class="surface-head">
            <h2>${isEn ? 'Squad Usage Insights' : 'إحصائيات الجلسة'}</h2>
            <button class="btn sm ghost" id="ins-refresh">${isEn ? 'Refresh' : 'تحديث'}</button>
          </div>
          <div class="checklist">${memberRows}</div>
        </div>

        <div class="inset-card">
          <div class="surface-head">
            <h2>${isEn ? 'Connection Doctor' : 'طبيب الاتصال (Connection Doctor)'}</h2>
            <button class="btn sm copper" id="ins-run-doctor">${isEn ? 'Run Diagnostics' : 'افحص المشكلة'}</button>
          </div>
          <div class="muted small">${isEn ? 'Checks Hub reachability, room token, Git, Claude Code, Antigravity, Node.js, and .mcp.json.' : 'يفحص الاتصال بالخادم، الصلاحيات، Git، Claude Code، Antigravity، وملف الربط.'}</div>
          ${doctorHtml}
        </div>
      </div>

      <div class="inset-card">
        <div class="surface-head">
          <h2>${isEn ? `Project Memory & Decision Log (${decisions.length})` : `ذاكرة المشروع وسجل القرارات (${decisions.length})`}</h2>
        </div>
        <form id="decision-add-form" class="inline-row" style="margin-bottom:10px">
          <input id="dec-title" type="text" placeholder="${isEn ? 'Record an architectural decision...' : 'أضف قراراً هندسياً للذاكرة...'}" required />
          <input id="dec-body" type="text" placeholder="${isEn ? 'Context or rationale...' : 'السبب أو التفاصيل...'}" required />
          <button type="submit" class="btn sm primary">${isEn ? 'Save' : 'حفظ'}</button>
        </form>
        <div class="stack">${decisionItems}</div>
      </div>

      <div class="two-col-cards">
        <div class="inset-card">
          <h2>${isEn ? 'Discord / Telegram Alerts (Optional)' : 'إشعارات Discord / Telegram (اختياري)'}</h2>
          <form id="webhook-form" class="stack">
            <select id="wh-type" aria-label="${isEn ? 'Alert service' : 'خدمة الإشعارات'}">
              <option value="none" ${state.room?.webhookType === 'none' ? 'selected' : ''}>${isEn ? 'Disabled' : 'معطّل'}</option>
              <option value="discord" ${state.room?.webhookType === 'discord' ? 'selected' : ''}>Discord Webhook</option>
              <option value="telegram" ${state.room?.webhookType === 'telegram' ? 'selected' : ''}>Telegram Bot</option>
              <option value="generic" ${state.room?.webhookType === 'generic' ? 'selected' : ''}>HTTPS Webhook</option>
            </select>
            <input id="wh-url" type="url" dir="ltr" placeholder="${esc(state.room?.webhookUrl || 'https://discord.com/api/webhooks/...')}" value="" />
            <input id="wh-chat" type="text" dir="ltr" placeholder="${esc(state.room?.telegramChatId || 'Telegram Chat ID')}" value="" />
            ${
              state.room?.webhookUrl || state.room?.telegramChatId
                ? `<label class="checkbox-row small"><input id="wh-clear" type="checkbox" /><span>${isEn ? 'Clear saved webhook URL / Chat ID' : 'مسح رابط الويب هوك ومعرّف الدردشة المحفوظين'}</span></label>`
                : ''
            }
            <button type="submit" class="btn sm primary">${isEn ? 'Save Alerts' : 'حفظ الإشعارات'}</button>
          </form>
        </div>

        <div class="inset-card">
          <h2>${isEn ? 'Custom Quick Prompt Chips' : 'أزرار أوامر سريعة مخصصة'}</h2>
          <form id="custom-prompt-form" class="inline-row" style="margin-bottom:10px">
            <input id="custom-prompt-input" type="text" placeholder="${isEn ? 'e.g. Run unit tests only' : 'مثال: شغّلوا الاختبارات فقط'}" required />
            <button type="submit" class="btn sm primary">${isEn ? '+ Add' : '+ إضافة'}</button>
          </form>
          <div class="btn-row">
            ${(state.customPrompts || [])
              .map(
                (p, idx) =>
                  `<span class="tag">${esc(p.slice(0, 32))}${p.length > 32 ? '…' : ''} <button type="button" class="mini-x" aria-label="${isEn ? 'Delete' : 'حذف'}" data-del-prompt="${idx}">✕</button></span>`
              )
              .join('')}
          </div>
        </div>
      </div>
    `);

    document.getElementById('ins-refresh')?.addEventListener('click', () => this.refresh(ctx));
    document.getElementById('ins-run-doctor')?.addEventListener('click', async () => {
      this.lastDoctor = await window.meshdev.runDoctor({
        hubUrl: state.hubUrl,
        roomCode: state.roomCode,
        token: state.token,
        projectDir: state.projectDir,
        role: state.role,
      });
      this.render(ctx);
      toast(isEn ? `Doctor complete: ${this.lastDoctor.okCount} OK · ${this.lastDoctor.failCount} issues` : `انتهى الفحص: ${this.lastDoctor.okCount} سليم · ${this.lastDoctor.failCount} يحتاج إصلاح`);
    });

    const doExport = async (format) => {
      try {
        const res = await fetch(`${state.hubUrl.replace(/\/+$/, '')}/api/rooms/${encodeURIComponent(state.roomCode)}/export?format=${format}`, {
          headers: { Authorization: `Bearer ${state.token}` },
          signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) {
          throw new Error(`Export failed (HTTP ${res.status})`);
        }
        const content = await res.text();
        const saved = await window.meshdev.saveReportFile({
          defaultName: `meshdev-${state.roomCode}.${format}`,
          content,
          format,
        });
        if (saved.saved) toast(`${isEn ? 'Saved report to' : 'تم حفظ التقرير في'} ${saved.path}`);
      } catch (err) {
        toast(err.message);
      }
    };
    document.getElementById('ins-export-md')?.addEventListener('click', () => doExport('md'));
    document.getElementById('ins-export-html')?.addEventListener('click', () => doExport('html'));

    document.getElementById('decision-add-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = document.getElementById('dec-title').value.trim();
      const body = document.getElementById('dec-body').value.trim();
      try {
        await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/decisions`, {
          method: 'POST',
          body: JSON.stringify({ authorId: state.agentId || 'human', authorName: state.owner || 'Operator', title, body }),
        });
        document.getElementById('dec-title').value = '';
        document.getElementById('dec-body').value = '';
        toast(isEn ? 'Decision saved to project memory!' : 'تم حفظ القرار في ذاكرة المشروع!');
      } catch (err) {
        toast(err.message);
      }
    });

    document.getElementById('webhook-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const clearSaved = Boolean(document.getElementById('wh-clear')?.checked);
        const rawUrl = document.getElementById('wh-url').value.trim();
        const rawChat = document.getElementById('wh-chat').value.trim();
        const payload = { webhookType: document.getElementById('wh-type').value };
        if (clearSaved) {
          payload.webhookUrl = null;
          payload.telegramChatId = null;
        } else {
          if (rawUrl) payload.webhookUrl = rawUrl;
          if (rawChat) payload.telegramChatId = rawChat;
        }
        await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/settings`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        toast(isEn ? 'Alert settings saved!' : 'تم حفظ إعدادات الإشعارات!');
      } catch (err) {
        toast(err.message);
      }
    });

    document.getElementById('custom-prompt-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const txt = document.getElementById('custom-prompt-input').value.trim();
      if (!txt) return;
      document.getElementById('custom-prompt-input').value = '';
      state.customPrompts = [...(state.customPrompts || []), txt].slice(0, 12);
      await window.meshdev.saveConfig({ customPrompts: state.customPrompts });
      this.render(ctx);
      ctx.renderQuickChips();
      toast(isEn ? 'Added quick prompt chip!' : 'تمت إضافة الزر السريع!');
    });

    root.querySelectorAll('[data-del-prompt]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number(btn.getAttribute('data-del-prompt'));
        state.customPrompts = (state.customPrompts || []).filter((_, i) => i !== idx);
        await window.meshdev.saveConfig({ customPrompts: state.customPrompts });
        this.render(ctx);
        ctx.renderQuickChips();
      });
    });
  },
};
