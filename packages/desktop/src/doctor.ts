import fs from 'node:fs';
import path from 'node:path';
import { getGitStatus } from './git-ops.js';
import { detectSystemInfo } from './system.js';

export interface DoctorCheck {
  id: string;
  labelAr: string;
  labelEn: string;
  status: 'ok' | 'warn' | 'fail';
  detail: string;
  fixAr: string;
  fixEn: string;
}

export async function runHealthDoctor(opts: {
  hubUrl: string;
  roomCode?: string;
  token?: string;
  projectDir?: string;
  role?: 'host' | 'guest' | null;
}): Promise<{ checks: DoctorCheck[]; okCount: number; failCount: number }> {
  const checks: DoctorCheck[] = [];
  const base = opts.hubUrl.trim().replace(/\/+$/, '');

  // 1. Hub reachability
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    let res: Response;
    try {
      res = await fetch(`${base}/health`, { signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
    if (res.ok) {
      checks.push({
        id: 'hub',
        labelAr: 'الاتصال بالخادم (Hub)',
        labelEn: 'Hub Reachability',
        status: 'ok',
        detail: base,
        fixAr: '',
        fixEn: '',
      });
    } else {
      checks.push({
        id: 'hub',
        labelAr: 'الاتصال بالخادم (Hub)',
        labelEn: 'Hub Reachability',
        status: 'fail',
        detail: `HTTP ${res.status}`,
        fixAr: 'تأكد أن جهاز المضيف مشغّل وأن الرابط صحيح.',
        fixEn: 'Ensure host Hub is running and the URL is correct.',
      });
    }
  } catch (err) {
    checks.push({
      id: 'hub',
      labelAr: 'الاتصال بالخادم (Hub)',
      labelEn: 'Hub Reachability',
      status: 'fail',
      detail: err instanceof Error ? err.message : String(err),
      fixAr: 'استخدم Tailscale أو شغّل Cloudflare Tunnel إذا كنتم على شبكات مختلفة.',
      fixEn: 'Use Tailscale or Cloudflare Tunnel when on different networks.',
    });
  }

  // 2. Room auth
  if (opts.roomCode && opts.token) {
    try {
      const res = await fetch(`${base}/api/rooms/${encodeURIComponent(opts.roomCode)}`, {
        headers: { Authorization: `Bearer ${opts.token}` },
        signal: AbortSignal.timeout(3500),
      });
      checks.push({
        id: 'auth',
        labelAr: 'رمز الغرفة والصلاحيات',
        labelEn: 'Room Token & Auth',
        status: res.ok ? 'ok' : 'fail',
        detail: res.ok ? opts.roomCode : `HTTP ${res.status}`,
        fixAr: res.ok ? '' : 'اطلب كود دعوة جديد من المضيف.',
        fixEn: res.ok ? '' : 'Ask the host for a fresh invite code.',
      });
    } catch {
      checks.push({
        id: 'auth',
        labelAr: 'رمز الغرفة والصلاحيات',
        labelEn: 'Room Token & Auth',
        status: 'warn',
        detail: 'Skipped (Hub unreachable)',
        fixAr: 'أصلح اتصال الخادم أولاً.',
        fixEn: 'Fix Hub connectivity first.',
      });
    }
  }

  // 3. System tools
  const sys = await detectSystemInfo();
  const addToolCheck = (
    id: string,
    labelAr: string,
    labelEn: string,
    st: { installed: boolean; version: string },
    severity: 'fail' | 'warn',
    fixAr: string,
    fixEn: string
  ) => {
    checks.push({
      id,
      labelAr,
      labelEn,
      status: st.installed ? 'ok' : severity,
      detail: st.installed ? st.version : 'Not found',
      fixAr: st.installed ? '' : fixAr,
      fixEn: st.installed ? '' : fixEn,
    });
  };

  addToolCheck(
    'claude',
    'أداة Claude Code',
    'Claude Code CLI',
    sys.tools.claude,
    opts.role === 'guest' ? 'fail' : 'warn',
    'ثبّت Claude Code CLI من موقع Anthropic الرسمي.',
    'Install Claude Code CLI from Anthropic.'
  );
  addToolCheck(
    'agy',
    'أداة Antigravity CLI (agy)',
    'Antigravity CLI (agy)',
    sys.tools.agy,
    'warn',
    'اختياري: لتشغيل النماذج مثل Neon/Carbon تلقائياً من داخل البرنامج.',
    'Optional: enables headless Neon/Carbon execution from the app.'
  );
  addToolCheck(
    'git',
    'برنامج Git',
    'Git',
    sys.tools.git,
    'fail',
    'ثبّت Git من git-scm.com لمزامنة الفروع والمراجعة.',
    'Install Git from git-scm.com for branch sync & reviews.'
  );
  addToolCheck(
    'node',
    'بيئة Node.js',
    'Node.js',
    sys.tools.node,
    'warn',
    'تثبيت Node.js يفعّل حارس منع تضارب الملفات وقنوات الدفع الفوري.',
    'Installing Node.js enables lock hooks and Channels push.'
  );
  addToolCheck(
    'network',
    'Tailscale أو Cloudflare Tunnel',
    'Tailscale / Cloudflared',
    {
      installed: sys.tools.tailscale.installed || sys.tools.cloudflared.installed,
      version: sys.tools.tailscale.installed
        ? `Tailscale (${sys.tailscaleIps[0] || 'ready'})`
        : sys.tools.cloudflared.installed
          ? sys.tools.cloudflared.version
          : '',
    },
    'warn',
    'مفيد للربط مع أخوياك خارج نفس الواي فاي.',
    'Recommended to connect friends outside your LAN.'
  );

  // 4. Project folder & MCP config
  if (opts.projectDir) {
    const exists = fs.existsSync(opts.projectDir);
    if (!exists) {
      checks.push({
        id: 'project',
        labelAr: 'مجلد المشروع',
        labelEn: 'Project Folder',
        status: 'fail',
        detail: opts.projectDir,
        fixAr: 'اختر مجلد مشروع موجود على الجهاز.',
        fixEn: 'Choose an existing project directory.',
      });
    } else {
      const gs = await getGitStatus(opts.projectDir);
      checks.push({
        id: 'git_repo',
        labelAr: 'حالة مستودع Git',
        labelEn: 'Git Repository',
        status: gs.isRepo ? (gs.hasRemote ? 'ok' : 'warn') : 'warn',
        detail: gs.isRepo ? `${gs.branch} (${gs.hasRemote ? 'remote OK' : 'no remote'})` : 'Not a git repo',
        fixAr: gs.isRepo ? (gs.hasRemote ? '' : 'اربط المشروع بـ GitHub لتبادل الفروع مع الفريق.') : 'نفّذ git init لمزامنة الكود.',
        fixEn: gs.isRepo ? (gs.hasRemote ? '' : 'Add a git remote to share branches.') : 'Initialize git to sync code.',
      });

      const mcpFile = path.join(opts.projectDir, '.mcp.json');
      checks.push({
        id: 'mcp_json',
        labelAr: 'ملف ربط Claude (.mcp.json)',
        labelEn: 'Claude .mcp.json',
        status: fs.existsSync(mcpFile) ? 'ok' : 'warn',
        detail: fs.existsSync(mcpFile) ? mcpFile : 'Missing',
        fixAr: fs.existsSync(mcpFile) ? '' : 'اضغط "جهّز Claude Code" في تبويب الربط.',
        fixEn: fs.existsSync(mcpFile) ? '' : 'Click "Setup Claude Code" in the Connect tab.',
      });
    }
  }

  return {
    checks,
    okCount: checks.filter((c) => c.status === 'ok').length,
    failCount: checks.filter((c) => c.status === 'fail').length,
  };
}
