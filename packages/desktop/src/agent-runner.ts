import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import {
  formatMeshEventEnvelope,
  formatPeerEnvelope,
  isSafeCliToken,
  type Message,
  type WsEvent,
} from '@meshdev/protocol';
import { createSafetyCheckpoint } from './git-ops.js';
import { findKnownWindowsBinary } from './system.js';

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

// Strict rate-limit patterns so "line 429", "port 1429", or "timeout after 5 hours" never false-trigger cooldown.
const RATE_LIMIT_RE =
  /\b(?:HTTP[/\s]+429|status["']?\s*[:=]\s*429|rate[_\s-]?limit(?:ed)?|quota[_\s-]?exceeded|usage[_\s-]?limit\s+reached|too\s+many\s+requests)\b/i;

const MAX_QUEUE_LEN = 20;

function killProcessTree(proc: ChildProcess | null) {
  if (!proc?.pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(proc.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
    } else {
      proc.kill('SIGTERM');
    }
  } catch {
    // ignore
  }
}

/**
 * Resolves a CLI binary on Windows without invoking cmd.exe whenever possible.
 * For npm `.cmd` shims, extracts the underlying `.js` entry script and runs `node.exe` directly
 * to completely eliminate BatBadBut (CVE-2024-27980) cmd.exe argument parsing.
 */
function resolveWindowsBinary(
  binName: string
): Promise<{ file: string; prefixArgs: string[]; viaShim: boolean; found: boolean }> {
  if (process.platform !== 'win32') {
    return Promise.resolve({ file: binName, prefixArgs: [], viaShim: false, found: true });
  }
  return new Promise((resolve) => {
    try {
      execFile(
        'where.exe',
        [binName],
        { timeout: 2500, windowsHide: true, cwd: process.env.SystemRoot || undefined },
        (err, stdout) => {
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
            try {
              const shimText = fs.readFileSync(shimPath, 'utf8');
              const dp0 = path.dirname(shimPath);
              const jsMatch = /["']?%~?dp0%?\\([^"'\r\n]+\.(?:js|mjs|cjs))["']?/i.exec(shimText);
              if (jsMatch) {
                const entryScript = path.resolve(dp0, jsMatch[1].replace(/\\/g, path.sep));
                if (fs.existsSync(entryScript)) {
                  execFile(
                    'where.exe',
                    ['node'],
                    { timeout: 2500, windowsHide: true, cwd: process.env.SystemRoot || undefined },
                    (nErr, nOut) => {
                      const nodeExe = !nErr
                        ? String(nOut || '')
                            .split(/\r?\n/)
                            .map((l) => l.trim())
                            .find((p) => /\.exe$/i.test(p))
                        : undefined;
                      resolve({ file: nodeExe || 'node.exe', prefixArgs: [entryScript], viaShim: false, found: true });
                    }
                  );
                  return;
                }
              }
            } catch {
              // fall through to cmd.exe shim with strict allowlisted args
            }
            resolve({ file: 'cmd.exe', prefixArgs: ['/d', '/c', shimPath], viaShim: true, found: true });
            return;
          }
          const known = findKnownWindowsBinary(binName);
          if (known) {
            if (/\.(cmd|bat)$/i.test(known)) {
              resolve({ file: 'cmd.exe', prefixArgs: ['/d', '/c', known], viaShim: true, found: true });
            } else {
              resolve({ file: known, prefixArgs: [], viaShim: false, found: true });
            }
            return;
          }
          resolve({ file: binName, prefixArgs: [], viaShim: false, found: false });
        }
      );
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

  private pushQueue(item: QueueItem) {
    if (this.queue.length >= MAX_QUEUE_LEN) {
      this.queue.shift();
      this.log('warn', `Queue cap (${MAX_QUEUE_LEN}) reached — dropped oldest pending task.`);
    }
    this.queue.push(item);
    this.emitStatus();
    void this.drainQueue();
  }

  private async postHub(pathSuffix: string, body: Record<string, unknown>, logErrors = false): Promise<boolean> {
    if (!this.opts) return false;
    try {
      const res = await fetch(`${this.opts.hubUrl.replace(/\/+$/, '')}/api/rooms/${encodeURIComponent(this.opts.roomCode)}${pathSuffix}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.opts.token}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok && logErrors) {
        this.log('warn', `تعذر نشر الرد في الغرفة (HTTP ${res.status}).`);
      }
      return res.ok;
    } catch (err) {
      if (logErrors) {
        this.log('warn', `تعذر نشر الرد في الغرفة: ${err instanceof Error ? err.message : String(err)}`);
      }
      return false;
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
    if (opts.model && !isSafeCliToken(opts.model)) throw new Error('Invalid model identifier');
    if (opts.effort && !isSafeCliToken(opts.effort)) throw new Error('Invalid effort identifier');
    if (opts.sessionId && !isSafeCliToken(opts.sessionId)) throw new Error('Invalid session identifier');
    if (!isSafeCliToken(opts.agentId)) throw new Error('Invalid agentId identifier');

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
    this.running = false;
    this.connected = false;
    this.queue = [];
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.activeProc) {
      killProcessTree(this.activeProc);
      this.activeProc = null;
    }
    if (this.ws) {
      this.ws.removeAllListeners();
      this.ws.close();
      this.ws = null;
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
      killProcessTree(this.activeProc);
      this.activeProc = null;
    }
    if (this.ws) {
      this.ws.removeAllListeners();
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
    this.pushQueue({ title, envelope, model, effort });
  }

  private connectWs() {
    if (!this.running || !this.opts) return;
    const { hubUrl, roomCode, token, agentId } = this.opts;
    const wsBase = hubUrl.replace(/\/+$/, '').replace(/^http/i, 'ws');
    const url = `${wsBase}/ws?room=${encodeURIComponent(roomCode)}&agentId=${encodeURIComponent(agentId)}`;

    const socket = new WebSocket(url, { headers: { Authorization: `Bearer ${token}` } });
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
        const rawModel = (p.model || this.opts.model || '').trim();
        const rawEffort = (p.effort || this.opts.effort || '').trim();
        const chosenModel = rawModel && isSafeCliToken(rawModel) ? rawModel : '';
        const chosenEffort = rawEffort && isSafeCliToken(rawEffort) ? rawEffort : '';
        if ((rawModel && !chosenModel) || (rawEffort && !chosenEffort)) {
          this.log('error', 'Rejected unsafe model/effort value in plan.execute event.');
          return;
        }
        const taskList = (p.tasks || [])
          .map((t) => `- ${t.id}: ${t.title}${t.expectedFiles?.length ? ` [files: ${t.expectedFiles.join(', ')}]` : ''}\n  ${t.description || ''}`)
          .join('\n');
        const body = [
          `Plan: ${p.planTitle}`,
          `Requested model: ${chosenModel || 'default'} | effort: ${chosenEffort || 'default'}`,
          `Your assigned slices:`,
          taskList,
          `Acquire file locks via mesh_lock before editing, work on branch ai/${this.opts.agentId}/${p.planId}, push commits, and submit each task via mesh_submit with test proof.`,
        ].join('\n');
        const envelope = formatMeshEventEnvelope(
          this.opts.roomCode,
          'plan.execute',
          { plan: p.planId, model: chosenModel || 'default', effort: chosenEffort || 'default' },
          body
        );
        const title = `تنفيذ خطة: ${p.planTitle}`;
        this.log('wake', `${title} (${chosenModel || 'default'}${chosenEffort ? ` · ${chosenEffort}` : ''})`);
        this.onNotify(title, `بدء تنفيذ ${p.tasks?.length || 0} مهام`);
        if (this.opts.mode !== 'antigravity-notify') {
          this.pushQueue({ title, envelope, model: chosenModel || null, effort: chosenEffort || null });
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
          this.pushQueue({ title, envelope, model: this.opts.model, effort: this.opts.effort });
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
    if (!opts.projectDir || !fs.existsSync(opts.projectDir)) {
      this.log('error', 'Project directory is missing or invalid — skipping CLI run.');
      return;
    }
    const cwd = opts.projectDir;
    const rawModel = (item.model || opts.model || '').trim();
    const rawEffort = (item.effort || opts.effort || '').trim();
    if ((rawModel && !isSafeCliToken(rawModel)) || (rawEffort && !isSafeCliToken(rawEffort))) {
      this.log('error', 'Blocked CLI execution due to invalid model or effort token.');
      return;
    }

    if (opts.autoCheckpoint) {
      if (fs.existsSync(path.join(cwd, '.git'))) {
        const cp = await createSafetyCheckpoint(cwd, opts.agentId);
        if (cp.ok && cp.ref) this.log('info', `نقطة حفظ تلقائية: ${cp.note}`);
        else if (!cp.ok) this.log('warn', `تعذر إنشاء نقطة حفظ: ${cp.note}`);
      } else {
        this.log('info', 'تم تخطي نقطة الحفظ (المجلد ليس مستودع Git).');
      }
    }

    const AGY_CLAUDE_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5']);
    const normalizedModel = rawModel === 'orchestrator' ? 'gemini-pro-orchestrator-neon' : rawModel;
    const baseModel = normalizedModel.replace(/-(?:low|medium|high|xhigh|max)$/i, '');
    const isClaudeOnly = /^(?:claude-|fable$|haiku$|opus$|sonnet$)/i.test(baseModel);
    const binName: 'agy' | 'claude' =
      opts.mode === 'claude' || (opts.mode === 'antigravity' && isClaudeOnly && !AGY_CLAUDE_MODELS.has(baseModel))
        ? 'claude'
        : 'agy';
    const resolved = await resolveWindowsBinary(binName);
    if (!resolved.found && process.platform === 'win32') {
      const msg = `أداة ${binName} غير موجودة (لا في PATH ولا في المسارات الافتراضية).`;
      this.log('error', msg);
      this.onNotify('الأداة غير مثبتة', msg);
      return;
    }

    const modelHasEffortSuffix =
      /-(?:low|medium|high|xhigh|max)$/i.test(normalizedModel) ||
      /^gemini-pro-orchestrator(?:-neon)?$/i.test(normalizedModel);
    const passEffort = binName === 'agy' && modelHasEffortSuffix ? '' : rawEffort;

    const cliArgs: string[] = [];
    if (resolved.viaShim) {
      cliArgs.push('-p');
    } else {
      cliArgs.push('-p', item.envelope);
    }
    if (opts.sessionId?.trim() && isSafeCliToken(opts.sessionId.trim())) {
      cliArgs.push(binName === 'agy' ? '--conversation' : '--resume', opts.sessionId.trim());
    }
    if (normalizedModel) cliArgs.push('--model', normalizedModel);
    if (passEffort) cliArgs.push('--effort', passEffort);
    if (binName === 'agy') cliArgs.push('--print-timeout', '180s');

    this.log(
      'info',
      `تشغيل ${binName} (${path.basename(resolved.file)})${normalizedModel ? ` --model ${normalizedModel}` : ''}${passEffort ? ` --effort ${passEffort}` : ''} داخل ${cwd}...`
    );

    let sawRateLimit = false;
    let exitCode: number | null = null;
    let stdoutAcc = '';
    let stderrAcc = '';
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
            ...(binName === 'claude' && passEffort ? { CLAUDE_CODE_EFFORT_LEVEL: passEffort } : {}),
          },
        });
      } catch (err) {
        this.log('error', `تعذر تشغيل ${binName}: ${err instanceof Error ? err.message : String(err)}`);
        resolve();
        return;
      }

      this.activeProc = child;
      if (resolved.viaShim) {
        child.stdin?.on('error', () => {
          // prevent unhandled EPIPE if shim exits early
        });
        child.stdin?.end(item.envelope, 'utf8');
      }

      const emitChunk = (level: 'out' | 'warn', buf: Buffer) => {
        const text = buf.toString('utf8');
        const trimmed = text.trim();
        if (!trimmed) return;
        if (level === 'out') {
          stdoutAcc = (stdoutAcc + text).slice(-16000);
        } else {
          stderrAcc = (stderrAcc + '\n' + trimmed).slice(-4000);
          if (RATE_LIMIT_RE.test(trimmed)) sawRateLimit = true;
        }
        this.log(level, trimmed.slice(0, 700));
      };
      child.stdout?.on('data', (b) => emitChunk('out', b));
      child.stderr?.on('data', (b) => emitChunk('warn', b));
      child.on('error', (err) => {
        this.log('error', `تعذر تشغيل ${binName}: ${err.message}`);
        this.activeProc = null;
        resolve();
      });
      child.on('close', (code) => {
        exitCode = code;
        this.log('info', `انتهت جولة ${binName} (code=${code ?? 'unknown'}).`);
        this.activeProc = null;
        resolve();
      });
    });

    const replyBody = stdoutAcc.trim();
    if (exitCode === 0 && replyBody) {
      await this.postHub(
        '/messages',
        {
          senderId: opts.agentId,
          msgType: 'status',
          model: normalizedModel || undefined,
          effort: passEffort || undefined,
          body: replyBody.slice(0, 12000),
        },
        true
      );
    } else if (exitCode !== 0) {
      const errPreview = (stderrAcc || replyBody || `exit code ${exitCode ?? 'unknown'}`).trim().slice(0, 260);
      this.log('error', `فشلت جولة ${binName}: ${errPreview}`);
      this.onNotify(`خطأ ${binName}`, errPreview);
    }

    if (sawRateLimit && exitCode !== 0 && RATE_LIMIT_RE.test(stderrAcc)) {
      this.log('warn', 'تم اكتشاف حد الاشتراك (Rate Limit) — تفعيل التهدئة التلقائية لمدة 15 دقيقة.');
      await this.postHub(`/agents/${encodeURIComponent(opts.agentId)}/cooldown`, {
        minutes: 15,
        reason: 'Detected rate/quota limit error from CLI stderr',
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
  if (
    !opts.projectDir ||
    !fs.existsSync(opts.projectDir) ||
    !fs.statSync(opts.projectDir).isDirectory() ||
    /["\r\n&|<>^%!();`]|\\$/.test(opts.projectDir)
  ) {
    throw new Error('Invalid project directory path');
  }
  const cwd = opts.projectDir;
  if (opts.model && !isSafeCliToken(opts.model)) throw new Error('Invalid model identifier');
  if (opts.effort && !isSafeCliToken(opts.effort)) throw new Error('Invalid effort identifier');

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

  const knownClaude = process.platform === 'win32' ? findKnownWindowsBinary('claude') : null;
  const claudeBin =
    knownClaude && !/["\r\n&|<>^%!();`]/.test(knownClaude) ? knownClaude : 'claude';
  const claudeArgs = [claudeBin];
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

  const child = spawn(claudeBin, claudeArgs.slice(1), { cwd, env, shell: false, detached: true, stdio: 'ignore' });
  child.unref();
}
