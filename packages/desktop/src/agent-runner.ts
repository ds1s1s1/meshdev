import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import WebSocket from 'ws';
import { formatPeerEnvelope, type Message, type WsEvent } from '@meshdev/protocol';
import { createSafetyCheckpoint } from './git-ops.js';

export interface AgentRunnerOptions {
  mode: 'claude' | 'antigravity' | 'antigravity-notify';
  hubUrl: string;
  roomCode: string;
  token: string;
  agentId: string;
  projectDir?: string;
  sessionId?: string;
  model?: string;
  effort?: string;
  autoCheckpoint?: boolean;
}

export interface AgentLogEntry {
  ts: string;
  level: 'info' | 'wake' | 'out' | 'warn' | 'error';
  text: string;
}

export interface AgentRunnerStatus {
  running: boolean;
  connected: boolean;
  mode: 'claude' | 'antigravity' | 'antigravity-notify' | null;
  busy: boolean;
  queueLength: number;
  model: string | null;
  effort: string | null;
}

interface QueueItem {
  title: string;
  envelope: string;
  model?: string | null;
  effort?: string | null;
}

const RATE_LIMIT_RE = /429|rate.?limit|5.?hour|quota.?exceeded|usage.?limit/i;

function resolveWindowsBinary(binName: string): Promise<{ file: string; prefixArgs: string[]; viaShim: boolean; found: boolean }> {
  if (process.platform !== 'win32') {
    return Promise.resolve({ file: binName, prefixArgs: [], viaShim: false, found: true });
  }
  return new Promise((resolve) => {
    try {
      execFile('where.exe', [binName], { timeout: 2500, windowsHide: true }, (err, stdout) => {
        const lines = !err
          ? String(stdout || '')
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter(Boolean)
          : [];
        const exePath = lines.find((p) => /\.exe$/i.test(p));
        if (exePath) {
          resolve({ file: exePath, prefixArgs: [], viaShim: false, found: true });
          return;
        }
        const shimPath = lines.find((p) => /\.(cmd|bat)$/i.test(p));
        if (shimPath) {
          resolve({ file: 'cmd.exe', prefixArgs: ['/d', '/c', shimPath], viaShim: true, found: true });
          return;
        }
        resolve({ file: binName, prefixArgs: [], viaShim: false, found: false });
      });
    } catch {
      resolve({ file: binName, prefixArgs: [], viaShim: false, found: false });
    }
  });
}

export class AgentRunnerController {
  private ws: WebSocket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private activeProc: ChildProcess | null = null;
  private opts: AgentRunnerOptions | null = null;
  private queue: QueueItem[] = [];
  private busy = false;
  private running = false;
  private connected = false;

  constructor(
    private readonly onLog: (entry: AgentLogEntry) => void,
    private readonly onStatus: (status: AgentRunnerStatus) => void,
    private readonly onNotify: (title: string, body: string) => void
  ) {}

  private log(level: AgentLogEntry['level'], text: string) {
    this.onLog({ ts: new Date().toISOString(), level, text });
  }

  private emitStatus() {
    this.onStatus(this.getStatus());
  }

  private async postHub(pathSuffix: string, body: Record<string, unknown>) {
    if (!this.opts) return;
    try {
      await fetch(`${this.opts.hubUrl.replace(/\/+$/, '')}/api/rooms/${encodeURIComponent(this.opts.roomCode)}${pathSuffix}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.opts.token}`,
        },
        body: JSON.stringify(body),
      });
    } catch {
      // ignore transient activity update failures
    }
  }

  getStatus(): AgentRunnerStatus {
    return {
      running: this.running,
      connected: this.connected,
      mode: this.opts?.mode ?? null,
      busy: this.busy,
      queueLength: this.queue.length,
      model: this.opts?.model ?? null,
      effort: this.opts?.effort ?? null,
    };
  }

  start(opts: AgentRunnerOptions): AgentRunnerStatus {
    this.stop();
    this.opts = opts;
    this.running = true;
    this.queue = [];
    const modelInfo = opts.model ? ` [${opts.model}${opts.effort ? ` · ${opts.effort}` : ''}]` : '';
    this.log(
      'info',
      opts.mode === 'claude'
        ? `تم تشغيل مساعد Claude Code التلقائي${modelInfo} في ${opts.roomCode}`
        : opts.mode === 'antigravity'
          ? `تم تشغيل مساعد Antigravity CLI${modelInfo} في ${opts.roomCode}`
          : `تم تشغيل مراقب إشعارات Antigravity${modelInfo} في ${opts.roomCode}`
    );
    this.connectWs();
    this.emitStatus();
    return this.getStatus();
  }

  emergencyKill(reason = 'STOP ALL'): AgentRunnerStatus {
    this.queue = [];
    if (this.activeProc) {
      try {
        this.activeProc.kill();
      } catch {
        // ignore
      }
      this.activeProc = null;
    }
    this.busy = false;
    this.log('error', `إيقاف طوارئ: ${reason}`);
    this.emitStatus();
    return this.getStatus();
  }

  stop(): AgentRunnerStatus {
    this.running = false;
    this.connected = false;
    this.busy = false;
    this.queue = [];
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.activeProc) {
      try {
        this.activeProc.kill();
      } catch {
        // ignore
      }
      this.activeProc = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.emitStatus();
    return this.getStatus();
  }

  enqueueManual(title: string, envelope: string, model?: string | null, effort?: string | null) {
    if (!this.running || !this.opts) {
      this.log('warn', 'شغّل المساعد التلقائي أولاً قبل إرسال أمر تنفيذ.');
      return;
    }
    this.queue.push({ title, envelope, model, effort });
    this.emitStatus();
    void this.drainQueue();
  }

  private connectWs() {
    if (!this.running || !this.opts) return;
    const { hubUrl, roomCode, token, agentId } = this.opts;
    const wsBase = hubUrl.replace(/\/+$/, '').replace(/^http/i, 'ws');
    const url = `${wsBase}/ws?room=${encodeURIComponent(roomCode)}&token=${encodeURIComponent(token)}&agentId=${encodeURIComponent(agentId)}`;

    const socket = new WebSocket(url);
    this.ws = socket;

    socket.on('open', () => {
      this.connected = true;
      this.log('info', 'متصل بغرفة العمليات — بانتظار المهام والخطط.');
      this.emitStatus();
    });

    socket.on('message', (raw) => {
      if (!this.opts) return;
      let ev: WsEvent;
      try {
        ev = JSON.parse(String(raw)) as WsEvent;
      } catch {
        return;
      }

      if (ev.type === 'room.emergency_stop') {
        this.emergencyKill('تم ضغط زر STOP ALL من غرفة العمليات');
        this.onNotify('STOP ALL', 'تم إيقاف جميع الوكلاء فوراً.');
        return;
      }

      if (ev.type === 'plan.execute') {
        if (ev.targetAgent && ev.targetAgent !== this.opts.agentId) return;
        const p = ev.payload as {
          planId: string;
          planTitle: string;
          model?: string | null;
          effort?: string | null;
          tasks?: Array<{ id: string; title: string; description?: string; expectedFiles?: string[] }>;
        };
        const chosenModel = p.model || this.opts.model || '';
        const chosenEffort = p.effort || this.opts.effort || '';
        const taskList = (p.tasks || [])
          .map((t) => `- ${t.id}: ${t.title}${t.expectedFiles?.length ? ` [files: ${t.expectedFiles.join(', ')}]` : ''}\n  ${t.description || ''}`)
          .join('\n');
        const prompt = [
          `[MESHDEV EXECUTE PLAN ${p.planId}] ${p.planTitle}`,
          `Requested model: ${chosenModel || 'default'} | effort: ${chosenEffort || 'default'}`,
          `Your assigned slices:`,
          taskList,
          `Acquire file locks via mesh_lock before editing, work on branch ai/${this.opts.agentId}/${p.planId}, push commits, and submit each task via mesh_submit with test proof.`,
        ].join('\n');
        const title = `تنفيذ خطة: ${p.planTitle}`;
        this.log('wake', `${title} (${chosenModel || 'default'}${chosenEffort ? ` · ${chosenEffort}` : ''})`);
        this.onNotify(title, `بدء تنفيذ ${p.tasks?.length || 0} مهام`);
        if (this.opts.mode !== 'antigravity-notify') {
          this.queue.push({ title, envelope: prompt, model: chosenModel || null, effort: chosenEffort || null });
          this.emitStatus();
          void this.drainQueue();
        }
        return;
      }

      if (ev.type === 'peer.wake' || ev.type === 'human.directive') {
        const msg = ev.payload as Message;
        if (msg.senderId === this.opts.agentId) return;
        if (ev.targetAgent && ev.targetAgent !== this.opts.agentId) return;
        const envelope = formatPeerEnvelope({
          roomCode: this.opts.roomCode,
          senderName: msg.senderName,
          senderOwner: msg.senderOwner,
          msgType: msg.msgType,
          taskId: msg.taskId,
          body: msg.body,
        });
        const title = `رسالة من ${msg.senderName} (${msg.msgType})`;
        this.log('wake', `${title}: ${msg.body.slice(0, 140)}`);
        this.onNotify(title, msg.body.slice(0, 160));
        if (this.opts.mode !== 'antigravity-notify') {
          this.queue.push({ title, envelope, model: this.opts.model, effort: this.opts.effort });
          this.emitStatus();
          void this.drainQueue();
        }
      } else if (ev.type === 'task.unblocked') {
        const payload = ev.payload as { task: { id: string; title: string }; unblockedBy: string };
        const title = `مهمة ${payload.task.id} جاهزة للتنفيذ`;
        this.log('wake', `${title} (${payload.task.title})`);
        this.onNotify(title, payload.task.title);
      } else if (ev.type === 'ready.requested') {
        this.log('wake', 'طلب القائد فحص الجاهزية (Ready Check)!');
        this.onNotify('Ready Check', 'القائد يطلب تأكيد جاهزيتك في الغرفة.');
      }
    });

    socket.on('close', () => {
      this.connected = false;
      this.emitStatus();
      if (!this.running) return;
      this.log('warn', 'انقطع الاتصال بالخادم — إعادة المحاولة خلال 3 ثوانٍ...');
      this.reconnectTimer = setTimeout(() => this.connectWs(), 3000);
    });

    socket.on('error', (err) => {
      this.log('error', `خطأ اتصال: ${err.message}`);
    });
  }

  private async drainQueue() {
    if (this.busy || !this.running || !this.opts) return;
    this.busy = true;
    this.emitStatus();

    while (this.running && this.queue.length > 0 && this.opts) {
      const next = this.queue.shift()!;
      this.emitStatus();
      await this.postHub(`/agents/${encodeURIComponent(this.opts.agentId)}/profile`, {
        activity: next.title.slice(0, 60),
      });
      await this.runCliTurn(next, this.opts);
      await this.postHub(`/agents/${encodeURIComponent(this.opts.agentId)}/profile`, {
        activity: 'idle',
      });
    }

    this.busy = false;
    this.emitStatus();
  }

  private async runCliTurn(item: QueueItem, opts: AgentRunnerOptions): Promise<void> {
    const cwd = opts.projectDir && fs.existsSync(opts.projectDir) ? opts.projectDir : process.cwd();
    const chosenModel = (item.model || opts.model || '').trim();
    const chosenEffort = (item.effort || opts.effort || '').trim();

    if (opts.autoCheckpoint && opts.projectDir) {
      const cp = await createSafetyCheckpoint(cwd, opts.agentId);
      if (cp.ok && cp.ref) this.log('info', `نقطة حفظ تلقائية: ${cp.note}`);
    }

    const binName = opts.mode === 'antigravity' ? 'agy' : 'claude';
    const resolved = await resolveWindowsBinary(binName);
    if (!resolved.found && process.platform === 'win32') {
      this.log('warn', `أداة ${binName} غير موجودة على PATH. تم حفظ التنبيه في السجل.`);
      return;
    }

    const cliArgs: string[] = [];
    if (resolved.viaShim) {
      cliArgs.push('-p');
    } else {
      cliArgs.push('-p', item.envelope);
    }
    if (opts.sessionId?.trim()) {
      cliArgs.push(opts.mode === 'antigravity' ? '--conversation' : '--resume', opts.sessionId.trim());
    }
    if (chosenModel) {
      cliArgs.push('--model', chosenModel);
    }
    if (chosenEffort) {
      cliArgs.push('--effort', chosenEffort);
    }

    this.log(
      'info',
      `تشغيل ${binName}${chosenModel ? ` --model ${chosenModel}` : ''}${chosenEffort ? ` --effort ${chosenEffort}` : ''} داخل ${cwd}...`
    );

    let sawRateLimit = false;
    await new Promise<void>((resolve) => {
      let child: ChildProcess;
      try {
        child = spawn(resolved.file, [...resolved.prefixArgs, ...cliArgs], {
          cwd,
          shell: false,
          windowsHide: true,
          stdio: [resolved.viaShim ? 'pipe' : 'ignore', 'pipe', 'pipe'],
          env: {
            ...process.env,
            MESHDEV_HUB_URL: opts.hubUrl,
            MESHDEV_ROOM: opts.roomCode,
            MESHDEV_TOKEN: opts.token,
            MESHDEV_AGENT_ID: opts.agentId,
            ...(opts.mode === 'claude' && chosenEffort ? { CLAUDE_CODE_EFFORT_LEVEL: chosenEffort } : {}),
          },
        });
      } catch (err) {
        this.log('error', `تعذر تشغيل ${binName}: ${err instanceof Error ? err.message : String(err)}`);
        resolve();
        return;
      }

      this.activeProc = child;
      if (resolved.viaShim) {
        child.stdin?.end(item.envelope, 'utf8');
      }

      const emitChunk = (level: 'out' | 'warn', buf: Buffer) => {
        const text = buf.toString('utf8').trim();
        if (!text) return;
        if (RATE_LIMIT_RE.test(text)) sawRateLimit = true;
        this.log(level, text.slice(0, 700));
      };
      child.stdout?.on('data', (b) => emitChunk('out', b));
      child.stderr?.on('data', (b) => emitChunk('warn', b));
      child.on('error', (err) => {
        this.log('error', `تعذر تشغيل ${binName}: ${err.message}`);
        this.activeProc = null;
        resolve();
      });
      child.on('close', (code) => {
        this.log('info', `انتهت جولة ${binName} (code=${code ?? 'unknown'}).`);
        this.activeProc = null;
        resolve();
      });
    });

    if (sawRateLimit) {
      this.log('warn', 'تم اكتشاف حد الاشتراك (Rate Limit) — تفعيل التهدئة التلقائية لمدة 15 دقيقة.');
      await this.postHub(`/agents/${encodeURIComponent(opts.agentId)}/cooldown`, {
        minutes: 15,
        reason: 'Detected rate/quota limit output from CLI',
      });
      this.onNotify('تهدئة الاشتراك', 'تم تعليق المساعد مؤقتاً لحماية رصيدك.');
      this.stop();
    }
  }
}

export function launchClaudeInteractiveWindow(opts: {
  projectDir: string;
  hubUrl: string;
  roomCode: string;
  token: string;
  agentId: string;
  owner: string;
  model?: string;
  effort?: string;
}): void {
  const cwd = opts.projectDir && fs.existsSync(opts.projectDir) ? opts.projectDir : process.cwd();
  const env = {
    ...process.env,
    MESHDEV_HUB_URL: opts.hubUrl,
    MESHDEV_ROOM: opts.roomCode,
    MESHDEV_TOKEN: opts.token,
    MESHDEV_AGENT_ID: opts.agentId,
    MESHDEV_AGENT_NAME: 'Claude Code',
    MESHDEV_OWNER: opts.owner,
    ...(opts.effort ? { CLAUDE_CODE_EFFORT_LEVEL: opts.effort } : {}),
  };

  const claudeArgs = ['claude'];
  if (opts.model) claudeArgs.push('--model', opts.model);
  if (opts.effort) claudeArgs.push('--effort', opts.effort);

  if (process.platform === 'win32') {
    const child = spawn(
      'cmd.exe',
      ['/c', 'start', 'MeshDev Claude Code', '/D', cwd, 'cmd.exe', '/k', ...claudeArgs],
      { env, shell: false, detached: true, stdio: 'ignore' }
    );
    child.unref();
    return;
  }

  const child = spawn('claude', claudeArgs.slice(1), { cwd, env, shell: false, detached: true, stdio: 'ignore' });
  child.unref();
}
