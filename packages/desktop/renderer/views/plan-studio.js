window.PlanStudioView = {
  render(ctx) {
    const { state, esc, hubFetch, toast } = ctx;
    const root = document.getElementById('tab-plans');
    if (!root) return;
    const meta = window.MESH_META;
    const isEn = state.lang === 'en';
    const plans = state.plans || [];
    const agents = state.agents || [];
    const pLabels = meta.PLAN_LABELS[state.lang] || meta.PLAN_LABELS.ar;

    const templateChips = meta.MISSION_TEMPLATES.map(
      (t) => `<button type="button" class="qchip" data-tpl-prompt="${esc(isEn && t.promptEn ? t.promptEn : t.prompt)}" data-tpl-id="${esc(t.id)}">${esc(isEn ? t.en : t.ar)}</button>`
    ).join('');

    const presetBtns = Object.entries(meta.SMART_PRESETS)
      .map(
        ([k, p]) =>
          `<button type="button" class="btn sm" data-apply-preset="${k}">${esc(isEn ? p.labelEn : p.labelAr)}</button>`
      )
      .join('');

    const planCards =
      plans.length === 0
        ? `<div class="empty-state">${isEn ? 'Submit your first mission above — Antigravity and Claude Code teammates will propose a conflict-free plan here.' : 'أرسل طلبك الأول بالأعلى — سيتناقش Antigravity وأخوياك على Claude ويرجعون لك بخطة مرتّبة هنا.'}</div>`
        : plans
            .map((plan) => {
              const slicesHtml = (plan.slices || []).length
                ? `<div class="slice-table">
                    ${plan.slices
                      .map((s) => {
                        const assignedAgent = agents.find((a) => a.agentId === s.assignee);
                        const models = meta.modelsFor(assignedAgent?.runtime || 'claude-code');
                        const selectedModel = s.model || assignedAgent?.model || models[0].id;
                        const modelSpec = models.find((m) => m.id === selectedModel) || models[0];
                        const selectedEffort = s.effort || assignedAgent?.effort || modelSpec.defaultEffort;

                        return `
                          <div class="slice-row" style="border-inline-start:3px solid ${esc(assignedAgent?.color || '#5EA6FF')}">
                            <div class="slice-main">
                              <strong><span class="cobalt-text">${esc(s.id)}</span> ${esc(s.title)}${s.taskId ? ` <span class="tag ready">${esc(s.taskId)}</span>` : ''}</strong>
                              <div class="muted small">${esc(s.description || '')}</div>
                              ${(s.expectedFiles || []).length ? `<div class="small muted mono">${esc(s.expectedFiles.join(', '))}</div>` : ''}
                            </div>
                            <div class="slice-controls">
                              <select class="compact-sel" data-slice-field="assignee" aria-label="${isEn ? 'Assignee' : 'المسؤول'}" data-plan="${esc(plan.id)}" data-slice="${esc(s.id)}">
                                <option value="">${isEn ? 'Unassigned' : 'غير مخصص'}</option>
                                ${agents.map((a) => `<option value="${esc(a.agentId)}" ${s.assignee === a.agentId ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
                              </select>
                              <select class="compact-sel" data-slice-field="model" aria-label="${isEn ? 'Model' : 'النموذج'}" data-plan="${esc(plan.id)}" data-slice="${esc(s.id)}">
                                ${models.map((m) => `<option value="${esc(m.id)}" ${selectedModel === m.id ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}
                              </select>
                              <select class="compact-sel" data-slice-field="effort" aria-label="${isEn ? 'Effort' : 'الجهد'}" data-plan="${esc(plan.id)}" data-slice="${esc(s.id)}">
                                ${modelSpec.efforts.map((ef) => `<option value="${esc(ef)}" ${selectedEffort === ef ? 'selected' : ''}>${esc(ef)}</option>`).join('')}
                              </select>
                            </div>
                          </div>`;
                      })
                      .join('')}
                  </div>`
                : `<div class="muted small">${isEn ? 'Waiting for squad proposal...' : 'بانتظار اقتراح الخطة من الفريق... (يمكنك أيضاً إضافة قسم يدوياً أو انتظار الوكلاء)'}</div>`;

              const signOffs = agents
                .map((a) => {
                  const ok = plan.signOffs && plan.signOffs[a.agentId];
                  return `<span class="tag ${ok ? 'ready' : ''}">${esc(a.name)}: ${ok ? (isEn ? 'Signed' : 'موافق') : isEn ? 'Pending' : 'بانتظار'}</span>`;
                })
                .join(' ');

              const revNotes = (plan.revisionNotes || [])
                .map((n) => `<div class="small muted">↩ ${esc(n.author)}: ${esc(n.note)}</div>`)
                .join('');

              return `
                <div class="inset-card plan-card">
                  <div class="item-head">
                    <div>
                      <strong style="font-size:1.05rem">${esc(plan.title)}</strong>
                      <div class="muted small">${esc(plan.id)} · ${esc(plan.requestBody.length > 120 ? `${plan.requestBody.slice(0, 120)}…` : plan.requestBody)}</div>
                    </div>
                    <span class="tag ${plan.status === 'completed' || plan.status === 'approved' ? 'ready' : plan.status === 'executing' ? 'cobalt' : 'warn'}">${esc(pLabels[plan.status] || plan.status)}</span>
                  </div>

                  ${signOffs ? `<div class="btn-row" style="margin-top:8px">${signOffs}</div>` : ''}
                  ${revNotes ? `<div style="margin-top:6px">${revNotes}</div>` : ''}

                  <div style="margin-top:10px">${slicesHtml}</div>

                  <div class="plan-actions">
                    <button class="btn sm" data-plan-signoff="${esc(plan.id)}">${isEn ? 'Sign off my slice' : 'موافق على قسمي'}</button>
                    <input class="compact-input" data-revise-input="${esc(plan.id)}" type="text" placeholder="${isEn ? 'Request slice changes...' : 'اطلب تعديل التوزيع بالعربي...'}" />
                    <button class="btn sm" data-plan-revise="${esc(plan.id)}">${isEn ? 'Request edit' : 'اطلب تعديل'}</button>
                    ${
                      plan.status === 'proposed' || plan.status === 'planning'
                        ? `<button class="btn sm ready" data-plan-approve="${esc(plan.id)}">${isEn ? 'Approve → DAG Tasks' : 'اعتمد وحوّل لمهام'}</button>`
                        : ''
                    }
                    ${
                      plan.status === 'approved' || plan.status === 'executing'
                        ? `<button class="btn sm copper" data-plan-exec-mine="${esc(plan.id)}">${isEn ? 'Execute Mine' : 'نفّذ قسمي الآن'}</button>
                           <button class="btn sm primary" data-plan-exec-all="${esc(plan.id)}">${isEn ? 'Execute All' : 'نفّذ الكل'}</button>`
                        : ''
                    }
                  </div>
                </div>`;
            })
            .join('');

    ctx.setHtml(root, `
      <div class="page-head">
        <h1>${isEn ? 'Plan Studio & Shared Missions' : 'استوديو الطلبات والخطط المشتركة'}</h1>
        <p class="muted">${isEn ? 'Describe your goal once — Antigravity and Claude Code teammates split slices, pick models, and sign off before writing code.' : 'أرسل فكرتك بالعربي — يتوزع Antigravity وأخوياك على Claude ويرجعون لك بخطة قابلة للتعديل قبل كتابة أي سطر كود.'}</p>
      </div>

      <div class="inset-card">
        <div class="surface-head">
          <h2>${isEn ? 'New Squad Mission' : 'طلب جديد للفريق'}</h2>
          <div class="btn-row"><span class="muted small">${isEn ? 'Quick preset:' : 'وضع النماذج السريع:'}</span>${presetBtns}</div>
        </div>
        <div class="quick-chips" style="margin-top:0">${templateChips}</div>
        <form id="mission-form" class="stack">
          <input id="mission-title" type="text" placeholder="${isEn ? 'Mission title (e.g. Checkout V2 & Stripe Webhooks)' : 'عنوان الطلب (مثال: نظام تسجيل الدخول والدفع)'}" required />
          <textarea id="mission-body" rows="3" placeholder="${isEn ? 'Describe what you want to build in plain language...' : 'اشرح وش تبغى بالعربي البسيط...'}" required></textarea>
          <div class="btn-row" style="justify-content:flex-end">
            <button type="submit" class="btn primary lg">${isEn ? 'Plan Together' : 'خطّطوا معاً'}</button>
          </div>
        </form>
      </div>

      <div class="stack" style="margin-top:4px">${planCards}</div>
    `);

    root.querySelectorAll('[data-tpl-prompt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.getElementById('mission-title').value = btn.textContent.trim();
        document.getElementById('mission-body').value = btn.getAttribute('data-tpl-prompt') || '';
      });
    });

    root.querySelectorAll('[data-apply-preset]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const preset = meta.SMART_PRESETS[btn.getAttribute('data-apply-preset')];
        if (!preset) return;
        const myChoice = state.role === 'host' ? preset.antigravity : preset.claude;
        state.model = myChoice.model;
        state.effort = myChoice.effort;
        await window.meshdev.saveConfig({ model: state.model, effort: state.effort });
        if (state.agentId && state.roomCode) {
          await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/agents/${encodeURIComponent(state.agentId)}/profile`, {
            method: 'POST',
            body: JSON.stringify({ model: state.model, effort: state.effort }),
          }).catch(() => {});
        }
        const rm = document.getElementById('runner-model');
        const re = document.getElementById('runner-effort');
        if (rm) {
          rm.value = state.model;
          rm.dispatchEvent(new Event('change'));
        }
        if (re) re.value = state.effort;
        toast(isEn ? `Applied preset: ${preset.labelEn} (${myChoice.model} · ${myChoice.effort})` : `تم تطبيق الوضع: ${preset.labelAr} (${myChoice.model} · ${myChoice.effort})`);
        ctx.renderAll();
      });
    });

    document.getElementById('mission-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = document.getElementById('mission-title').value.trim();
      const requestBody = document.getElementById('mission-body').value.trim();
      if (!title || !requestBody) return;
      try {
        await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/plans`, {
          method: 'POST',
          body: JSON.stringify({ title, requestBody, createdBy: state.owner || 'Operator' }),
        });
        document.getElementById('mission-title').value = '';
        document.getElementById('mission-body').value = '';
        toast(isEn ? 'Mission sent to the squad!' : 'تم إرسال الطلب للفريق لبدء التخطيط المشترك!');
      } catch (err) {
        toast(err.message);
      }
    });

    root.querySelectorAll('[data-slice-field]').forEach((sel) => {
      sel.addEventListener('change', async () => {
        const planId = sel.getAttribute('data-plan');
        const sliceId = sel.getAttribute('data-slice');
        const field = sel.getAttribute('data-slice-field');
        const val = sel.value || null;
        try {
          await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/plans/${encodeURIComponent(planId)}/slices/${encodeURIComponent(sliceId)}`, {
            method: 'PATCH',
            body: JSON.stringify({ [field]: val }),
          });
          toast(isEn ? 'Slice updated!' : 'تم تحديث القسم!');
        } catch (err) {
          toast(err.message);
        }
      });
    });

    root.querySelectorAll('[data-plan-signoff]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const planId = btn.getAttribute('data-plan-signoff');
        try {
          await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/plans/${encodeURIComponent(planId)}/signoff`, {
            method: 'POST',
            body: JSON.stringify({ agentId: state.agentId || 'human-operator', approved: true }),
          });
          toast(isEn ? 'Sign-off recorded!' : 'تم تسجيل موافقتك على الخطة!');
        } catch (err) {
          toast(err.message);
        }
      });
    });

    root.querySelectorAll('[data-plan-revise]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const planId = btn.getAttribute('data-plan-revise');
        const input = root.querySelector(`[data-revise-input="${CSS.escape(planId)}"]`);
        const note = input?.value?.trim();
        if (!note) return toast(isEn ? 'Enter revision notes first' : 'اكتب ملاحظة التعديل أولاً');
        try {
          await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/plans/${encodeURIComponent(planId)}/revise`, {
            method: 'POST',
            body: JSON.stringify({ note, authorName: state.owner || 'Operator' }),
          });
          const sent = root.querySelector(`[data-revise-input="${CSS.escape(planId)}"]`);
          if (sent) sent.value = '';
          toast(isEn ? 'Revision sent to the squad!' : 'تم إرسال طلب التعديل للفريق!');
        } catch (err) {
          toast(err.message);
        }
      });
    });

    root.querySelectorAll('[data-plan-approve]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const planId = btn.getAttribute('data-plan-approve');
        try {
          await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/plans/${encodeURIComponent(planId)}/approve`, {
            method: 'POST',
            body: JSON.stringify({ authorName: state.owner || 'Operator' }),
          });
          toast(isEn ? 'Plan approved and converted to DAG tasks!' : 'تم اعتماد الخطة وتحويلها لمهام!');
        } catch (err) {
          toast(err.message);
        }
      });
    });

    root.querySelectorAll('[data-plan-exec-mine]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const planId = btn.getAttribute('data-plan-exec-mine');
        try {
          const res = await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/plans/${encodeURIComponent(planId)}/execute`, {
            method: 'POST',
            body: JSON.stringify({ targetAgentId: state.agentId, model: state.model || null, effort: state.effort || null }),
          });
          if (!res?.dispatchedTo?.length) {
            toast(isEn ? 'No unfinished slice assigned to you in this plan.' : 'لا يوجد قسم غير مكتمل مخصّص لك في هذه الخطة.');
          } else {
            toast(isEn ? 'Started executing your slice!' : 'بدأ تنفيذ قسمك!');
          }
        } catch (err) {
          toast(err.message);
        }
      });
    });

    root.querySelectorAll('[data-plan-exec-all]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const planId = btn.getAttribute('data-plan-exec-all');
        try {
          await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/plans/${encodeURIComponent(planId)}/execute`, {
            method: 'POST',
            body: JSON.stringify({}),
          });
          toast(isEn ? 'Plan dispatched to all teammates!' : 'تم إطلاق تنفيذ الخطة لجميع أعضاء الفريق!');
        } catch (err) {
          toast(err.message);
        }
      });
    });
  },
};
