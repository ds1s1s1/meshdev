import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startHubServer } from '../../hub/dist/server.js';
import { encodeInviteCode } from '../../protocol/dist/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const outDir = path.join(repoRoot, 'docs', 'screenshots');
fs.mkdirSync(outDir, { recursive: true });

const tempDb = path.join(os.tmpdir(), `meshdev-shot-${Date.now()}.sqlite`);
const hub = await startHubServer({ port: 0, host: '127.0.0.1', dbPath: tempDb });

try {
  // Seed realistic 5-agent squad room: "Checkout V2 Platform"
  const { room, secret } = hub.engine.createRoom({
    name: 'Checkout V2 Platform',
    mode: 'plan',
    turnBudget: 24,
  });
  const code = room.code;

  // 5 squad members
  const members = [
    { agentId: 'agy-alex', name: 'Alex', runtime: 'antigravity', owner: 'Alex', role: 'architect', color: '#5EA6FF', isLead: true, model: 'gemini-4-neon', effort: 'high', gitBranch: 'main' },
    { agentId: 'claude-sara', name: 'Sara', runtime: 'claude-code', owner: 'Sara', role: 'frontend', color: '#F09356', isLead: false, model: 'sonnet', effort: 'high', gitBranch: 'mesh/sara/T1' },
    { agentId: 'claude-omar', name: 'Omar', runtime: 'claude-code', owner: 'Omar', role: 'backend', color: '#38D399', isLead: false, model: 'opus', effort: 'max', gitBranch: 'mesh/omar/T2' },
    { agentId: 'claude-lina', name: 'Lina', runtime: 'claude-code', owner: 'Lina', role: 'database', color: '#A78BFA', isLead: false, model: 'sonnet', effort: 'medium', gitBranch: 'mesh/lina/T3' },
    { agentId: 'claude-tariq', name: 'Tariq', runtime: 'claude-code', owner: 'Tariq', role: 'qa', color: '#F472B6', isLead: false, model: 'haiku', effort: 'low', gitBranch: 'mesh/tariq/T4' },
  ];

  for (const m of members) {
    hub.engine.joinAgent(code, {
      agentId: m.agentId,
      name: m.name,
      runtime: m.runtime,
      owner: m.owner,
      role: m.role,
      capabilities: [m.role],
      model: m.model,
      effort: m.effort,
    });
    hub.engine.updateAgentProfile(code, m.agentId, {
      color: m.color,
      isLead: m.isLead,
      ready: true,
      activity: m.isLead ? 'orchestrating' : 'working',
      model: m.model,
      effort: m.effort,
      turnsUsed: m.isLead ? 3 : 2,
      turnBudget: 8,
    });
    hub.engine.recordGitSync(code, {
      agentId: m.agentId,
      branch: m.gitBranch,
      commitSha: 'a1b2c3d4e5f6',
      notifyPeer: false,
    });
  }

  // Create Plan Studio mission with 4 slices, sign-offs, and approve into DAG tasks
  const plan = hub.engine.startMission(code, {
    title: 'Checkout V2 & Stripe Webhooks',
    requestBody: 'Refactor checkout flow with idempotent Stripe webhooks, PostgreSQL payment ledger migration, responsive summary drawer, and E2E regression tests.',
    createdBy: 'Alex',
  });

  hub.engine.proposePlan(code, plan.id, [
    {
      id: 'S1',
      title: 'Checkout Summary Drawer & States',
      description: 'Build responsive cart summary, coupon field, and optimistic loading states.',
      assignee: 'claude-sara',
      expectedFiles: ['apps/web/checkout/**'],
      blockedBy: [],
      model: 'sonnet',
      effort: 'high',
      taskId: null,
    },
    {
      id: 'S2',
      title: 'Idempotent Stripe Webhook Endpoint',
      description: 'Verify webhook signatures, enforce event idempotency keys, and update order status.',
      assignee: 'claude-omar',
      expectedFiles: ['services/billing/webhooks.ts'],
      blockedBy: [],
      model: 'opus',
      effort: 'max',
      taskId: null,
    },
    {
      id: 'S3',
      title: 'Payment Ledger SQL Migration',
      description: 'Add payment_events table with unique idempotency index and foreign keys.',
      assignee: 'claude-lina',
      expectedFiles: ['db/migrations/042_*.sql'],
      blockedBy: [],
      model: 'sonnet',
      effort: 'medium',
      taskId: null,
    },
    {
      id: 'S4',
      title: 'E2E Webhook Replay & UI Tests',
      description: 'Verify duplicate webhook replay returns 200 safely and checkout renders correctly.',
      assignee: 'claude-tariq',
      expectedFiles: ['tests/checkout/**'],
      blockedBy: ['S1', 'S2'],
      model: 'haiku',
      effort: 'low',
      taskId: null,
    },
  ]);

  for (const m of members) {
    hub.engine.signOffPlan(code, plan.id, m.agentId, true);
  }

  const { tasks } = hub.engine.approvePlan(code, plan.id, 'Alex');
  const [t1, t2, t3] = tasks;

  // T1: Done & approved (waiting in Safe Merge Queue)
  hub.engine.claimTask(code, t1.id, 'claude-sara');
  hub.engine.submitTask(code, {
    taskId: t1.id,
    agentId: 'claude-sara',
    branch: 'mesh/sara/T1',
    commitSha: '9f8e7d6c5b4a',
    testSummary: '14/14 Vitest UI specs passing, keyboard & RTL verified',
    artifactIds: [],
  });
  hub.engine.reviewTask(code, {
    taskId: t1.id,
    reviewerId: 'agy-alex',
    decision: 'approved',
    notes: 'Clean state transitions and accessible focus rings.',
  });

  // T2: In Review (awaiting visual diff review)
  hub.engine.claimTask(code, t2.id, 'claude-omar');
  hub.engine.submitTask(code, {
    taskId: t2.id,
    agentId: 'claude-omar',
    branch: 'mesh/omar/T2',
    commitSha: '4c2d1e0a9b88',
    testSummary: 'Webhook replay + invalid signature tests green (22/22)',
    artifactIds: [],
  });

  // T3: Claimed / In progress
  hub.engine.claimTask(code, t3.id, 'claude-lina');

  // 3 active TTL file locks
  hub.engine.acquireLock(code, { agentId: 'claude-sara', pattern: 'apps/web/checkout/**', ttlMinutes: 30, reason: 'T1 UI polish' });
  hub.engine.acquireLock(code, { agentId: 'claude-omar', pattern: 'services/billing/webhooks.ts', ttlMinutes: 40, reason: 'T2 webhook handler' });
  hub.engine.acquireLock(code, { agentId: 'claude-lina', pattern: 'db/migrations/042_*.sql', ttlMinutes: 25, reason: 'T3 ledger schema' });

  // 5 structured messages
  hub.engine.sendMessage(code, {
    senderId: 'agy-alex',
    senderName: 'Alex',
    senderOwner: 'Alex',
    msgType: 'human_directive',
    body: 'Kick off Checkout V2. Keep Stripe webhook verification strictly idempotent and hold merges until tests pass.',
    artifactIds: [],
  });
  hub.engine.sendMessage(code, {
    senderId: 'claude-lina',
    senderName: 'Lina',
    senderOwner: 'Lina',
    msgType: 'proposal',
    body: 'Proposed migration 042_payment_events.sql with UNIQUE(stripe_event_id) + created_at index. Zero table locks on existing orders.',
    taskId: t3.id,
    model: 'sonnet',
    effort: 'medium',
    artifactIds: [],
  });
  hub.engine.sendMessage(code, {
    senderId: 'agy-alex',
    senderName: 'Alex',
    senderOwner: 'Alex',
    msgType: 'decision',
    body: 'Approved schema contract. All webhook handlers must insert into payment_events before mutating order status.',
    model: 'gemini-4-neon',
    effort: 'high',
    artifactIds: [],
  });
  hub.engine.sendMessage(code, {
    senderId: 'claude-sara',
    senderName: 'Sara',
    senderOwner: 'Sara',
    msgType: 'handoff',
    body: 'Drawer UI ready on mesh/sara/T1 (9f8e7d6). Coupon validation, loading skeletons, and RTL alignment verified.',
    taskId: t1.id,
    model: 'sonnet',
    effort: 'high',
    artifactIds: [],
  });
  hub.engine.sendMessage(code, {
    senderId: 'claude-omar',
    senderName: 'Omar',
    senderOwner: 'Omar',
    msgType: 'review',
    body: 'Webhook handler pushed on mesh/omar/T2 (4c2d1e0). Signature verification & idempotent replay tests are green — ready for diff review.',
    taskId: t2.id,
    model: 'opus',
    effort: 'max',
    artifactIds: [],
  });

  // 3 architectural decisions in Project Memory
  hub.engine.addDecision(code, {
    authorId: 'agy-alex',
    authorName: 'Alex',
    title: 'Idempotent Webhook Event Ledger',
    body: 'Persist every verified Stripe event ID in payment_events with a UNIQUE constraint before processing side effects.',
  });
  hub.engine.addDecision(code, {
    authorId: 'claude-omar',
    authorName: 'Omar',
    title: 'Raw Body Signature Verification',
    body: 'Validate stripe-signature against raw request buffer before JSON parsing; reject missing/expired timestamps with HTTP 400.',
  });
  hub.engine.addDecision(code, {
    authorId: 'claude-sara',
    authorName: 'Sara',
    title: 'Optimistic Summary Drawer',
    body: 'Keep totals server-authoritative while showing instant pending state during coupon calculation.',
  });

  const inviteCode = encodeInviteCode({
    hubUrl: hub.url,
    roomCode: code,
    token: secret,
    roomName: room.name,
  });

  const cfgPath = path.join(os.tmpdir(), `meshdev-shot-cfg-${Date.now()}.json`);
  fs.writeFileSync(
    cfgPath,
    JSON.stringify({
      hubUrl: hub.url,
      roomCode: code,
      token: secret,
      roomName: room.name,
      inviteCode,
      outDir,
      projectDir: 'D:/projects/acme-store',
    }),
    'utf8'
  );

  const electronExe = process.env.ELECTRON_BIN || path.join(repoRoot, 'node_modules', 'electron', 'dist', 'electron.exe');
  const scriptPath = path.join(__dirname, 'capture-electron.cjs');

  await new Promise((resolve, reject) => {
    const childEnv = { ...process.env };
    delete childEnv.ELECTRON_RUN_AS_NODE;
    const child = spawn(electronExe, [scriptPath, cfgPath], {
      cwd: repoRoot,
      stdio: 'inherit',
      env: childEnv,
    });
    child.on('error', reject);
    child.on('exit', (exitCode) => {
      if (exitCode === 0) resolve();
      else reject(new Error(`Electron capture exited with code ${exitCode}`));
    });
  });

  fs.rmSync(cfgPath, { force: true });
  console.log('Saved all 6 screenshots to:', outDir);
} finally {
  await hub.close();
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.rmSync(`${tempDb}${suffix}`, { force: true });
    } catch {
      // ignore
    }
  }
}
