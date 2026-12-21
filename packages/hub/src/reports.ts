import type { RoomSnapshot } from '@meshdev/protocol';

export interface MemberUsageStat {
  agentId: string;
  name: string;
  runtime: string;
  role: string;
  model: string;
  effort: string;
  turnsUsed: number;
  turnBudget: number;
  messagesSent: number;
  tasksDone: number;
  reviewsDone: number;
  activeLocks: number;
}

export interface UsageInsights {
  roomCode: string;
  totalTurns: number;
  turnBudget: number;
  totalMessages: number;
  totalTasks: number;
  tasksDone: number;
  tasksMerged: number;
  totalDecisions: number;
  byMember: MemberUsageStat[];
  byModel: Record<string, { messages: number; tasksDone: number }>;
}

export interface MessageCountOverrides {
  totalMessages: number;
  bySender: Map<string, number>;
  byModel: Record<string, number>;
}

export interface TaskAndDecisionOverrides {
  totalTasks: number;
  tasksDone: number;
  tasksMerged: number;
  totalDecisions: number;
  doneByAssignee: Map<string, number>;
  reviewsByReviewer: Map<string, number>;
  doneByModel: Record<string, number>;
}

export function computeUsageInsights(
  snap: RoomSnapshot,
  counts?: MessageCountOverrides,
  taskStats?: TaskAndDecisionOverrides
): UsageInsights {
  const byMember: MemberUsageStat[] = snap.agents.map((a) => ({
    agentId: a.agentId,
    name: a.name,
    runtime: a.runtime,
    role: a.role,
    model: a.model || 'default',
    effort: a.effort || 'default',
    turnsUsed: a.turnsUsed,
    turnBudget: a.turnBudget,
    messagesSent: counts ? (counts.bySender.get(a.agentId) ?? 0) : snap.messages.filter((m) => m.senderId === a.agentId).length,
    tasksDone: taskStats
      ? (taskStats.doneByAssignee.get(a.agentId) ?? 0)
      : snap.tasks.filter((t) => t.assignee === a.agentId && t.status === 'done').length,
    reviewsDone: taskStats
      ? (taskStats.reviewsByReviewer.get(a.agentId) ?? 0)
      : snap.tasks.filter((t) => t.reviewer === a.agentId).length,
    activeLocks: snap.locks.filter((l) => l.agentId === a.agentId).length,
  }));

  const byModel: Record<string, { messages: number; tasksDone: number }> = {};
  if (counts) {
    for (const [k, v] of Object.entries(counts.byModel)) {
      byModel[k] = { messages: v, tasksDone: 0 };
    }
  } else {
    for (const m of snap.messages) {
      if (!m.model) continue;
      const key = m.effort ? `${m.model} (${m.effort})` : m.model;
      byModel[key] = byModel[key] ?? { messages: 0, tasksDone: 0 };
      byModel[key].messages++;
    }
  }
  if (taskStats) {
    for (const [k, v] of Object.entries(taskStats.doneByModel)) {
      byModel[k] = byModel[k] ?? { messages: 0, tasksDone: 0 };
      byModel[k].tasksDone += v;
    }
  } else {
    for (const t of snap.tasks) {
      if (t.status !== 'done' || !t.assignedModel) continue;
      const key = t.assignedEffort ? `${t.assignedModel} (${t.assignedEffort})` : t.assignedModel;
      byModel[key] = byModel[key] ?? { messages: 0, tasksDone: 0 };
      byModel[key].tasksDone++;
    }
  }

  return {
    roomCode: snap.room.code,
    totalTurns: snap.room.turnsUsed,
    turnBudget: snap.room.turnBudget,
    totalMessages: counts ? counts.totalMessages : snap.messages.length,
    totalTasks: taskStats ? taskStats.totalTasks : snap.tasks.length,
    tasksDone: taskStats ? taskStats.tasksDone : snap.tasks.filter((t) => t.status === 'done').length,
    tasksMerged: taskStats ? taskStats.tasksMerged : snap.tasks.filter((t) => Boolean(t.mergedAt)).length,
    totalDecisions: taskStats ? taskStats.totalDecisions : snap.decisions.length,
    byMember,
    byModel,
  };
}

function escapeHtml(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function exportMarkdownReport(snap: RoomSnapshot): string {
  const insights = computeUsageInsights(snap);
  const lines: string[] = [
    `# MeshDev Session Report — ${snap.room.name} (${snap.room.code})`,
    '',
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Mode:** ${snap.room.mode} | **Status:** ${snap.room.status}`,
    `- **Turns Used:** ${insights.totalTurns} / ${insights.turnBudget}`,
    `- **Tasks Done:** ${insights.tasksDone} / ${insights.totalTasks} (Merged: ${insights.tasksMerged})`,
    '',
    '## Squad Members',
    '',
    '| Name | Runtime | Role | Model | Effort | Turns | Tasks Done | Reviews |',
    '| :--- | :--- | :--- | :--- | :--- | ---: | ---: | ---: |',
  ];

  for (const m of insights.byMember) {
    lines.push(
      `| ${m.name} | ${m.runtime} | ${m.role} | ${m.model} | ${m.effort} | ${m.turnsUsed} | ${m.tasksDone} | ${m.reviewsDone} |`
    );
  }

  lines.push('', '## Plans & Missions', '');
  if (snap.plans.length === 0) {
    lines.push('_No plans recorded._');
  } else {
    for (const p of snap.plans) {
      lines.push(`### ${p.title} (${p.status})`);
      lines.push(p.requestBody, '');
      for (const s of p.slices) {
        lines.push(
          `- **${s.id}:** ${s.title} — Assignee: \`${s.assignee || 'unassigned'}\` · Model: \`${s.model || 'default'}\` (\`${s.effort || 'default'}\`)`
        );
      }
      lines.push('');
    }
  }

  lines.push('## Tasks & Commits', '');
  for (const t of snap.tasks) {
    lines.push(
      `- **[${t.status.toUpperCase()}] ${t.id}: ${t.title}** — Owner: \`${t.assignee || '-'}\`${t.branch ? ` · Branch: \`${t.branch}\`` : ''}${t.commitSha ? ` @ \`${t.commitSha.slice(0, 8)}\`` : ''}${t.mergedAt ? ' · **MERGED**' : ''}`
    );
    if (t.testSummary) lines.push(`  - Tests: ${t.testSummary}`);
    if (t.reviewNotes) lines.push(`  - Review (${t.reviewer || 'peer'}): ${t.reviewNotes}`);
  }

  lines.push('', '## Decision Log', '');
  if (snap.decisions.length === 0) {
    lines.push('_No decisions recorded._');
  } else {
    for (const d of snap.decisions) {
      lines.push(`- **${d.title}** (${d.authorName}, ${d.createdAt}): ${d.body}`);
    }
  }

  return lines.join('\n') + '\n';
}

export function exportHtmlReport(snap: RoomSnapshot): string {
  const md = exportMarkdownReport(snap);
  const insights = computeUsageInsights(snap);
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<title>MeshDev Report — ${escapeHtml(snap.room.name)}</title>
<style>
  body { font-family: 'Segoe UI', Tahoma, sans-serif; background: #0e1013; color: #f3f4f6; max-width: 960px; margin: 32px auto; padding: 0 20px; line-height: 1.6; }
  h1, h2 { color: #f3f4f6; border-bottom: 1px solid rgba(255,255,255,0.1); padding-bottom: 6px; }
  .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin: 20px 0; }
  .stat { background: #15181e; border: 1px solid rgba(255,255,255,0.1); border-radius: 12px; padding: 14px; text-align: center; }
  .stat strong { display: block; font-size: 1.5rem; color: #5ea6ff; }
  pre { background: #15181e; border: 1px solid rgba(255,255,255,0.1); border-radius: 12px; padding: 16px; white-space: pre-wrap; direction: ltr; text-align: left; }
</style>
</head>
<body>
  <h1>تقرير جلسة MeshDev — ${escapeHtml(snap.room.name)} (${escapeHtml(snap.room.code)})</h1>
  <div class="stats">
    <div class="stat"><strong>${insights.byMember.length}</strong>أعضاء الفريق</div>
    <div class="stat"><strong>${insights.tasksDone}/${insights.totalTasks}</strong>المهام المنجزة</div>
    <div class="stat"><strong>${insights.totalTurns}/${insights.turnBudget}</strong>التبادلات</div>
    <div class="stat"><strong>${insights.totalDecisions}</strong>القرارات</div>
  </div>
  <h2>التقرير الكامل</h2>
  <pre>${escapeHtml(md)}</pre>
</body>
</html>`;
}
