export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/**
 * Single source of truth for the 11 minimalist MeshDev MCP tools.
 * Shared across Hub Streamable HTTP MCP, Claude Code bridge, and Antigravity bridge.
 */
export const MESH_TOOLS: McpToolDef[] = [
  {
    name: 'mesh_join',
    description:
      'Register or refresh this agent in the MeshDev collaboration room with its AgentCard (role, model, effort, git branch) and return a compact room summary.',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'Unique agent ID (e.g. antigravity-pc1, claude-khalid)' },
        name: { type: 'string', description: 'Display name' },
        runtime: {
          type: 'string',
          enum: ['antigravity', 'claude-code', 'cursor', 'codex', 'windsurf', 'generic'],
          default: 'generic',
        },
        owner: { type: 'string', description: 'Human developer name' },
        role: {
          type: 'string',
          enum: ['architect', 'frontend', 'backend', 'database', 'qa', 'security', 'ui_ux', 'coder', 'reviewer', 'general'],
          default: 'general',
        },
        capabilities: { type: 'array', items: { type: 'string' }, default: [] },
        color: { type: 'string' },
        model: { type: 'string' },
        effort: { type: 'string' },
        activity: { type: 'string' },
        turnBudget: { type: 'integer', minimum: 0 },
        gitBranch: { type: 'string' },
        gitCommit: { type: 'string' },
      },
      required: ['agentId', 'name', 'owner'],
    },
  },
  {
    name: 'mesh_send',
    description:
      'Send a message to a teammate or the room. "handoff" gives work, "question" asks: both are delivered to targetAgent, and the answer comes back to you as a new turn. "status" only informs. "decision" is also saved to the project memory.',
    inputSchema: {
      type: 'object',
      properties: {
        senderId: { type: 'string' },
        senderName: { type: 'string' },
        senderOwner: { type: 'string' },
        msgType: {
          type: 'string',
          enum: ['proposal', 'decision', 'question', 'handoff', 'review', 'blocker', 'status', 'human_directive'],
        },
        targetAgent: { type: 'string', description: 'Teammate id, or "all". Omit to reach the lead' },
        taskId: { type: 'string' },
        replyTo: { type: 'integer', description: 'Id of the message this answers' },
        body: { type: 'string' },
        artifactIds: { type: 'array', items: { type: 'string' }, default: [] },
        model: { type: 'string' },
        effort: { type: 'string' },
      },
      required: ['senderId', 'msgType', 'body'],
    },
  },
  {
    name: 'mesh_wait',
    description:
      'Zero-token passive fallback wait: blocks until a peer.wake, human.directive, plan.execute, ready.requested, or task.unblocked event arrives.',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string' },
        timeoutSeconds: { type: 'integer', minimum: 1, maximum: 300, default: 60 },
      },
      required: ['agentId'],
    },
  },
  {
    name: 'mesh_tasks',
    description: 'List, create or claim tasks. A created task with an assignee starts at that teammate right away, or as soon as the tasks in blockedBy are done.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'create', 'claim'] },
        agentId: { type: 'string' },
        assignee: { type: 'string', description: 'Teammate id that does the task' },
        taskId: { type: 'string' },
        title: { type: 'string' },
        description: { type: 'string' },
        blockedBy: { type: 'array', items: { type: 'string' }, default: [] },
        expectedFiles: { type: 'array', items: { type: 'string' }, default: [] },
        assignedModel: { type: 'string' },
        assignedEffort: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'mesh_submit',
    description:
      'Submit your finished task for review by a teammate. testSummary says what you ran or checked and the result. branch and commitSha only when the work is on its own git branch.',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string' },
        taskId: { type: 'string' },
        branch: { type: 'string' },
        commitSha: { type: 'string' },
        testSummary: { type: 'string' },
        artifactIds: { type: 'array', items: { type: 'string' }, default: [] },
      },
      required: ['agentId', 'taskId', 'testSummary'],
    },
  },
  {
    name: 'mesh_review',
    description:
      'Approve or request changes on a peer task in_review. Self-approval is forbidden. Approving automatically unblocks dependent DAG tasks.',
    inputSchema: {
      type: 'object',
      properties: {
        reviewerId: { type: 'string' },
        taskId: { type: 'string' },
        decision: { type: 'string', enum: ['approved', 'changes_requested'] },
        notes: { type: 'string' },
      },
      required: ['reviewerId', 'taskId', 'decision', 'notes'],
    },
  },
  {
    name: 'mesh_lock',
    description:
      'Acquire, renew, release, or list TTL file/glob locks so concurrent agents never edit overlapping paths.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['acquire', 'renew', 'release', 'list'] },
        agentId: { type: 'string' },
        lockId: { type: 'string' },
        pattern: { type: 'string', description: 'Repo-relative file or glob pattern (e.g. src/ui/**)' },
        mode: { type: 'string', enum: ['exclusive', 'shared'], default: 'exclusive' },
        ttlMinutes: { type: 'integer', minimum: 1, maximum: 240, default: 20 },
        reason: { type: 'string', default: '' },
      },
      required: ['action'],
    },
  },
  {
    name: 'mesh_artifact',
    description: 'Store, retrieve, or list large artifacts (diffs, logs, schemas, plans, base64 screenshots) without bloating chat.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['put', 'get', 'list'] },
        agentId: { type: 'string' },
        artifactId: { type: 'string' },
        title: { type: 'string' },
        mimeType: { type: 'string', default: 'text/plain' },
        content: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'mesh_git_sync',
    description: 'Announce a pushed git branch/commit so peer agents can git fetch and inspect the exact state.',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string' },
        branch: { type: 'string' },
        commitSha: { type: 'string' },
        summary: { type: 'string', default: '' },
        notifyPeer: { type: 'boolean', default: false },
        targetAgent: { type: 'string' },
        taskId: { type: 'string' },
      },
      required: ['agentId', 'branch', 'commitSha'],
    },
  },
  {
    name: 'mesh_plan',
    description:
      'List plans, propose one (title and slices with assignee, expectedFiles, blockedBy by slice id), or sign off. The user approves a plan before it starts. Give planId only to replace an existing proposal.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'propose', 'signoff'] },
        agentId: { type: 'string' },
        planId: { type: 'string' },
        title: { type: 'string' },
        slices: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              description: { type: 'string' },
              assignee: { type: 'string' },
              expectedFiles: { type: 'array', items: { type: 'string' } },
              blockedBy: { type: 'array', items: { type: 'string' } },
              model: { type: 'string' },
              effort: { type: 'string' },
            },
            required: ['id', 'title'],
          },
        },
        approved: { type: 'boolean' },
      },
      required: ['action'],
    },
  },
  {
    name: 'mesh_memory',
    description: 'Read project Decision Log, add a key decision, or fetch compact Eco Mode context for this agent.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'context'] },
        agentId: { type: 'string' },
        title: { type: 'string' },
        body: { type: 'string' },
        planId: { type: 'string' },
      },
      required: ['action'],
    },
  },
];
