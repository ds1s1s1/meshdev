window.GitReviewView = {
  lastStatus: null,
  lastDiff: null,

  async refreshStatus(ctx) {
    if (!ctx.state.projectDir) return;
    this.lastStatus = await window.meshdev.gitStatus(ctx.state.projectDir);
    this.render(ctx);
  },

  renderDiffHtml(diffRes, isEn = false, esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')) {
    if (!diffRes || !diffRes.ok) {
      return `<div class="muted small">${esc(diffRes?.error || (isEn ? 'Select a branch to inspect diffs.' : 'اختر فرعاً لعرض الفروقات.'))}</div>`;
    }
    if (!diffRes.files.length) {
      return `<div class="muted small">${isEn ? 'No differences vs HEAD.' : 'لا توجد فروقات مقارنة بـ HEAD.'}</div>`;
    }
    return diffRes.files
      .map((f) => {
        const colored = f.diff
          .split(/\r?\n/)
          .map((line) => {
            const safe = esc(line);
            if (line.startsWith('+') && !line.startsWith('+++')) return `<div class="diff-add">${safe}</div>`;
            if (line.startsWith('-') && !line.startsWith('---')) return `<div class="diff-del">${safe}</div>`;
            if (line.startsWith('@@')) return `<div class="diff-hunk">${safe}</div>`;
            return `<div class="diff-ctx">${safe}</div>`;
          })
          .join('');
        return `
          <details class="diff-file" open>
            <summary><span class="mono">${esc(f.path)}</span> <span class="tag ready">+${Number(f.added) || 0}</span> <span class="tag err">-${Number(f.removed) || 0}</span></summary>
            <div class="diff-body" dir="ltr">${colored}</div>
          </details>`;
      })
      .join('');
  },

  render(ctx) {
    const { state, esc, hubFetch, toast } = ctx;
    const root = document.getElementById('tab-git');
    if (!root) return;
    const isEn = state.lang === 'en';
    const gs = this.lastStatus;
    const reviewTasks = (state.tasks || []).filter((t) => t.status === 'in_review');
    const mergeQueue = (state.tasks || []).filter((t) => t.status === 'done' && !t.mergedAt && t.branch);

    root.innerHTML = `
      <div class="page-head">
        <h1>${isEn ? 'Code & Visual Diff Review (Zero Git CLI)' : 'الكود والمراجعة المرئية (بدون أوامر Git)'}</h1>
        <p class="muted">${isEn ? 'Create your task branch, push work, review green/red diffs from teammates, and merge safely in order.' : 'أنشئ فرعك، ارفع شغلك، راجع تعديلات أخوياك بالأخضر والأحمر، وادمج بأمان.'}</p>
      </div>

      <div class="inset-card">
        <div class="surface-head">
          <div>
            <strong>${esc(state.projectDir || (isEn ? 'No project folder selected yet' : 'لم يتم اختيار مجلد مشروع بعد'))}</strong>
            ${gs?.isRepo ? `<div class="small muted mono">⎇ ${esc(gs.branch)} @ ${esc(gs.commitSha)} · ${gs.dirtyCount} ${isEn ? 'modified files' : 'ملف معدل'}</div>` : ''}
          </div>
          <div class="btn-row">
            <button class="btn sm" id="git-pick-dir">${isEn ? 'Change Folder' : 'تغيير المجلد'}</button>
            <button class="btn sm" id="git-refresh">${isEn ? 'Refresh' : 'تحديث'}</button>
          </div>
        </div>

        <div class="btn-row">
          <button class="btn sm cobalt" id="git-new-branch">${isEn ? 'Task Branch' : 'فرع مهمتي'}</button>
          <button class="btn sm primary" id="git-commit-push">${isEn ? 'Commit & Push' : 'حفظ ورفع (Commit & Push)'}</button>
          <button class="btn sm" id="git-fetch">${isEn ? 'Fetch Squad Branches' : 'سحب فروع الفريق'}</button>
          <button class="btn sm" id="git-checkpoint">${isEn ? 'Safety Checkpoint' : 'نقطة حفظ'}</button>
          <button class="btn sm warn" id="git-rollback">${isEn ? 'Rollback Checkpoint' : 'تراجع لآخر حفظ'}</button>
        </div>
      </div>

      <div class="two-col-cards">
        <div class="inset-card">
          <h2>${isEn ? `Awaiting Review (${reviewTasks.length})` : `بانتظار المراجعة (${reviewTasks.length})`}</h2>
          <div class="stack">
            ${
              reviewTasks.length === 0
                ? `<div class="empty-state">${isEn ? 'No tasks awaiting review right now.' : 'لا توجد مهام بانتظار المراجعة الآن.'}</div>`
                : reviewTasks
                    .map(
                      (t) => `
                      <div class="item-card">
                        <div class="item-head">
                          <strong><span class="cobalt-text">${esc(t.id)}</span> ${esc(t.title)}</strong>
                          <span class="tag review">${isEn ? 'Reviewer:' : 'المراجع:'} ${esc(t.suggestedReviewer || (isEn ? 'Any' : 'أي عضو'))}</span>
                        </div>
                        <div class="small mono" style="color:var(--ready);margin-top:4px">⎇ ${esc(t.branch || '')} @ ${esc((t.commitSha || '').slice(0, 7))}</div>
                        <div class="small muted">✓ ${esc(t.testSummary || '')}</div>
                        <div class="btn-row" style="margin-top:8px">
                          <button class="btn sm" data-diff-branch="${esc(t.branch || '')}">${isEn ? 'Inspect Diff' : 'عرض الفروقات'}</button>
                          <button class="btn sm ready" data-rev-ok="${esc(t.id)}">${isEn ? 'Approve' : 'اعتمد'}</button>
                          <button class="btn sm danger" data-rev-fix="${esc(t.id)}">${isEn ? 'Request Edits' : 'اطلب تعديل'}</button>
                        </div>
                      </div>`
                    )
                    .join('')
            }
          </div>
        </div>

        <div class="inset-card">
          <h2>${isEn ? `Safe Merge Queue (${mergeQueue.length})` : `طابور الدمج الآمن (${mergeQueue.length})`}</h2>
          <div class="stack">
            ${
              mergeQueue.length === 0
                ? `<div class="empty-state">${isEn ? 'No approved branches waiting to merge.' : 'لا توجد فروع معتمدة جاهزة للدمج بعد.'}</div>`
                : mergeQueue
                    .map(
                      (t) => `
                      <div class="item-card">
                        <div class="item-head">
                          <strong>${esc(t.id)}: ${esc(t.title)}</strong>
                          <span class="tag ready">${isEn ? 'Approved' : 'معتمدة'}</span>
                        </div>
                        <div class="small mono muted">${esc(t.branch)}</div>
                        <div class="btn-row" style="margin-top:8px">
                          <button class="btn sm" data-diff-branch="${esc(t.branch)}">Diff</button>
                          <button class="btn sm" data-merge-dry="${esc(t.branch)}">${isEn ? 'Dry-run Merge' : 'اختبار دمج'}</button>
                          <button class="btn sm ready" data-merge-do="${esc(t.id)}" data-merge-branch="${esc(t.branch)}">${isEn ? 'Merge & Mark Done' : 'دمج وتم'}</button>
                        </div>
                      </div>`
                    )
                    .join('')
            }
          </div>
        </div>
      </div>

      <div class="inset-card">
        <div class="surface-head">
          <h2>${isEn ? 'Visual Diff Inspector' : 'عارض فروقات الكود (Diff)'}</h2>
          <span class="muted small mono">${esc(this.lastDiff?.branch || '')}</span>
        </div>
        <div id="diff-container">${this.renderDiffHtml(this.lastDiff, isEn, esc)}</div>
      </div>
    `;

    document.getElementById('git-pick-dir')?.addEventListener('click', async () => {
      const picked = await window.meshdev.pickProjectFolder();
      if (picked) {
        state.projectDir = picked;
        await window.meshdev.saveConfig({ projectDir: picked });
        await this.refreshStatus(ctx);
      }
    });
    document.getElementById('git-refresh')?.addEventListener('click', () => this.refreshStatus(ctx));

    document.getElementById('git-new-branch')?.addEventListener('click', async () => {
      if (!state.projectDir) return toast(isEn ? 'Select project folder first' : 'اختر مجلد المشروع أولاً');
      const myTask = (state.tasks || []).find((t) => t.assignee === state.agentId && t.status !== 'done');
      const taskId = myTask?.id || `work-${Date.now().toString().slice(-4)}`;
      const res = await window.meshdev.gitCreateBranch(state.projectDir, state.owner || 'dev', taskId);
      toast(res.ok ? `${isEn ? 'Created branch:' : 'تم إنشاء فرع:'} ${res.branch}` : res.error || 'Error');
      await this.refreshStatus(ctx);
    });

    document.getElementById('git-commit-push')?.addEventListener('click', async () => {
      if (!state.projectDir) return toast(isEn ? 'Select project folder first' : 'اختر مجلد المشروع أولاً');
      const res = await window.meshdev.gitCommitPush(state.projectDir, `MeshDev update by ${state.owner || 'dev'}`);
      if (res.ok) {
        toast(res.pushed ? `${isEn ? 'Pushed to' : 'تم الرفع على'} ${res.branch}` : `${isEn ? 'Committed locally' : 'تم الحفظ محلياً'} (${res.commitSha.slice(0, 7)})`);
        if (state.roomCode && state.agentId) {
          await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/git-sync`, {
            method: 'POST',
            body: JSON.stringify({ agentId: state.agentId, branch: res.branch, commitSha: res.commitSha, notifyPeer: true }),
          }).catch(() => {});
        }
      } else {
        toast(res.error || (isEn ? 'Commit/push failed' : 'فشل الحفظ والرفع'));
      }
      await this.refreshStatus(ctx);
    });

    document.getElementById('git-fetch')?.addEventListener('click', async () => {
      if (!state.projectDir) return toast(isEn ? 'Select project folder first' : 'اختر مجلد المشروع أولاً');
      const res = await window.meshdev.gitFetch(state.projectDir);
      toast(res.ok ? (isEn ? 'Fetched squad updates!' : 'تم سحب تحديثات الفريق!') : res.output.slice(0, 120));
      await this.refreshStatus(ctx);
    });

    document.getElementById('git-checkpoint')?.addEventListener('click', async () => {
      if (!state.projectDir) return toast(isEn ? 'Select project folder first' : 'اختر مجلد المشروع أولاً');
      const res = await window.meshdev.gitCheckpoint(state.projectDir, state.agentId || 'manual');
      toast(res.note);
    });

    document.getElementById('git-rollback')?.addEventListener('click', async () => {
      if (!state.projectDir) return toast(isEn ? 'Select project folder first' : 'اختر مجلد المشروع أولاً');
      const res = await window.meshdev.gitRollback(state.projectDir);
      toast(res.note);
      await this.refreshStatus(ctx);
    });

    root.querySelectorAll('[data-diff-branch]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!state.projectDir) return toast(isEn ? 'Select project folder first' : 'اختر مجلد المشروع أولاً');
        this.lastDiff = await window.meshdev.gitDiff(state.projectDir, btn.getAttribute('data-diff-branch'));
        this.render(ctx);
      });
    });

    root.querySelectorAll('[data-rev-ok]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-rev-ok');
        try {
          await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/tasks/${encodeURIComponent(id)}/review`, {
            method: 'POST',
            body: JSON.stringify({ reviewerId: state.agentId || 'human-reviewer', decision: 'approved', notes: 'Approved via visual diff review' }),
          });
          toast(`${isEn ? 'Approved' : 'تم اعتماد'} ${id}!`);
        } catch (err) {
          toast(err.message);
        }
      });
    });

    root.querySelectorAll('[data-rev-fix]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-rev-fix');
        try {
          await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/tasks/${encodeURIComponent(id)}/review`, {
            method: 'POST',
            body: JSON.stringify({ reviewerId: state.agentId || 'human-reviewer', decision: 'changes_requested', notes: 'Please check diff comments and update.' }),
          });
          toast(`${isEn ? 'Requested edits on' : 'تم طلب تعديل على'} ${id}`);
        } catch (err) {
          toast(err.message);
        }
      });
    });

    root.querySelectorAll('[data-merge-dry]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!state.projectDir) return toast(isEn ? 'Select project folder first' : 'اختر مجلد المشروع أولاً');
        const res = await window.meshdev.gitMerge(state.projectDir, btn.getAttribute('data-merge-dry'), true);
        toast(res.ok ? (isEn ? 'Clean merge — zero conflicts!' : 'الدمج آمن بدون تعارضات!') : isEn ? 'Potential conflict detected' : 'يوجد تعارض محتمل — راجع الفروقات');
      });
    });

    root.querySelectorAll('[data-merge-do]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const taskId = btn.getAttribute('data-merge-do');
        const branch = btn.getAttribute('data-merge-branch');
        if (!state.projectDir) return toast(isEn ? 'Select project folder first' : 'اختر مجلد المشروع أولاً');
        const res = await window.meshdev.gitMerge(state.projectDir, branch, false);
        if (!res.ok) return toast(res.output.slice(0, 140));
        try {
          await hubFetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/tasks/${encodeURIComponent(taskId)}/merge`, {
            method: 'POST',
            body: '{}',
          });
          toast(`${isEn ? 'Merged' : 'تم دمج'} ${branch}!`);
        } catch (err) {
          toast(isEn ? `Merged locally, but failed to update Hub: ${err.message}` : `تم الدمج محلياً لكن فشل تحديث الغرفة: ${err.message}`);
        }
        await this.refreshStatus(ctx);
      });
    });
  },
};
