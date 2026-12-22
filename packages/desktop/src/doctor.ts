import fs from 'node:fs';
import type { AgentRunState, MeshApi, Runtime } from './api.js';
import { getGitStatus } from './git-ops.js';
import { hubSnapshot } from './hub-client.js';
import { say } from './messages.js';
import { addresses } from './network.js';
import type { StoredRoom } from './store.js';
import { CLI_OF, getTools } from './tools.js';

type Check = Awaited<ReturnType<MeshApi['runDoctor']>>['checks'][number];

/** What the checks look at. `room` is null on the start screen. */
export interface DoctorInput {
  room: (Pick<StoredRoom, 'isHost' | 'projectDir' | 'agents' | 'roomCode'> & { hubUrl: string; token: string }) | null;
  states: AgentRunState[];
  tunnelUrl: string | null;
}

const LABEL: Record<Runtime, string> = { 'claude-code': 'Claude Code', antigravity: 'Antigravity' };

export async function runDoctor({ room, states, tunnelUrl }: DoctorInput): Promise<{ checks: Check[] }> {
  const tools = await getTools(true);
  const checks: Check[] = [];
  const add = (id: string, status: Check['status'], label: string, detail: string, fix = '') =>
    checks.push({ id, status, label, detail, fix });

  const both: Runtime[] = ['claude-code', 'antigravity'];
  const anyInstalled = both.some((r) => tools[CLI_OF[r]].installed);
  for (const runtime of both) {
    const tool = tools[CLI_OF[runtime]];
    const name = LABEL[runtime];
    const used = room?.agents.some((a) => a.runtime === runtime) ?? false;
    if (!tool.installed) {
      add(
        CLI_OF[runtime],
        used || !anyInstalled ? 'fail' : 'warn',
        say(`برنامج ${name}`, name),
        say('غير مثبت على هذا الجهاز.', 'Not installed on this PC.'),
        used || !anyInstalled
          ? say(`ثبّت ${name} من موقعه الرسمي، ثم اضغط فحص مرة ثانية.`, `Install ${name} from its official site, then check again.`)
          : say(`ثبّته إذا تبي وكيل من ${name}.`, `Install it if you want a ${name} agent.`)
      );
      continue;
    }
    add(CLI_OF[runtime], 'ok', say(`برنامج ${name}`, name), say(`مثبت ${tool.version}`, `Installed ${tool.version}`).trim());

    const mine = states.filter((s) => s.runtime === runtime);
    const signedOut = tool.signedIn === false || mine.some((s) => s.error?.code === 'login_required');
    const signedIn = tool.signedIn === true || mine.some((s) => s.turns > 0);
    const label = say(`حساب ${name}`, `${name} account`);
    if (signedOut) {
      add(`${CLI_OF[runtime]}-login`, 'fail', label, say('ما سجلت الدخول.', 'You are not signed in.'), say('اضغط تسجيل الدخول جنب الوكيل.', 'Press Sign in next to the agent.'));
    } else if (signedIn) {
      add(`${CLI_OF[runtime]}-login`, 'ok', label, say('مسجل دخول.', 'Signed in.'));
    }
  }

  if (!tools.git.installed) {
    add(
      'git',
      'warn',
      'Git',
      say('غير مثبت، فما راح تشوف التغييرات ولا تقدر ترجع لنسخة سابقة.', 'Not installed, so you cannot see changes or go back to an earlier state.'),
      say('ثبّته من git-scm.com.', 'Install it from git-scm.com.')
    );
  }

  if (!room) return { checks };

  const folder = say('مجلد المشروع', 'Project folder');
  if (!room.projectDir || !fs.existsSync(room.projectDir)) {
    add('folder', 'fail', folder, room.projectDir || say('ما اخترت مجلد.', 'No folder chosen.'), say('اختر مجلد موجود على جهازك.', 'Choose a folder that exists on this PC.'));
  } else {
    add('folder', 'ok', folder, room.projectDir);
    if (tools.git.installed) {
      const repo = (await getGitStatus(room.projectDir)).isRepo;
      add(
        'repo',
        repo ? 'ok' : 'warn',
        say('متابعة التغييرات', 'Change tracking'),
        repo
          ? say('شغالة: تقدر تشوف التغييرات وترجع عنها.', 'On: you can see changes and undo them.')
          : say('المجلد ما فيه Git، فما تقدر ترجع عن تعديلات الوكلاء.', 'The folder does not use Git, so agent edits cannot be undone.'),
        repo ? '' : say('اطلب من أي وكيل: "فعّل Git في المشروع".', 'Ask any agent: "Set up Git in this project".')
      );
    }
  }

  const hub = room.isHost ? say('الغرفة على جهازك', 'The room on this PC') : say('جهاز صاحب الغرفة', "The host's PC");
  try {
    await hubSnapshot(room.hubUrl, room.token, room.roomCode);
    add('host', 'ok', hub, say('متصل.', 'Connected.'));
  } catch (err) {
    add(
      'host',
      'fail',
      hub,
      err instanceof Error ? err.message : String(err),
      room.isHost ? say('سكّر البرنامج وافتحه من جديد.', 'Close the app and open it again.') : say('تأكد أن جهازه شغال، أو اطلب منه دعوة جديدة.', 'Make sure their PC is on, or ask them for a new invite.')
    );
  }

  if (room.isHost) {
    const reach = addresses()[0]?.reach;
    const label = say('دعوة الأصدقاء', 'Inviting friends');
    const further = tools.cloudflared.installed
      ? say('للي برّا شبكتك، افتح رابط الإنترنت من نافذة الدعوة.', 'For friends elsewhere, turn on the internet link in the invite window.')
      : say('للي برّا شبكتك، ثبّت cloudflared أو Tailscale.', 'For friends elsewhere, install cloudflared or Tailscale.');
    if (tunnelUrl) add('invite', 'ok', label, say('الدعوة تشتغل من أي مكان.', 'Invites work from anywhere.'));
    else if (reach === 'tailscale') add('invite', 'ok', label, say('الدعوة تشتغل لأصدقائك في Tailscale.', 'Invites work for friends in your Tailscale network.'));
    else if (reach === 'lan') add('invite', 'ok', label, say('الدعوة تشتغل للأجهزة على نفس الشبكة.', 'Invites work for PCs on the same network.'), further);
    else add('invite', 'warn', label, say('جهازك مو متصل بأي شبكة.', 'This PC is not connected to a network.'), say('اتصل بالإنترنت ثم جرّب.', 'Connect to a network, then try again.'));
  }
  return { checks };
}
