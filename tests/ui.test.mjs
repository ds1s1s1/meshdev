import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startTestHub } from './helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rendererDir = path.join(root, 'packages/desktop/renderer');
const ARABIC = /[\u0600-\u06FF]/;

let hub;
let pages;
let rendererUrl;
let electron;
let nextId = 0;
const waiting = new Map();

function send(action, args = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    waiting.set(id, { resolve, reject });
    electron.send({ id, action, ...args });
  });
}

/** Runs a function inside the page and returns its result. */
const inPage = (fn, ...args) => send('evaluate', { code: `(${fn})(...${JSON.stringify(args)})` });

/** Waits until the function returns something true inside the page. */
const until = (condition, ...args) =>
  send('evaluate', {
    code: `(async () => {
      for (let i = 0; i < 100; i++) {
        if ((${condition})(...${JSON.stringify(args)})) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error('Not reached in 5 s: ' + ${JSON.stringify(String(condition))});
    })()`,
  });

const click = (selector) => inPage((s) => document.querySelector(s).click(), selector);
const visible = (selector) => until((s) => document.querySelector(s)?.getClientRects().length > 0, selector);

before(async () => {
  hub = await startTestHub();
  pages = http.createServer((req, res) => {
    const file = path.join(rendererDir, req.url === '/' ? 'index.html' : req.url);
    if (!fs.existsSync(file)) return res.writeHead(404).end();
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(file)];
    res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` }).end(fs.readFileSync(file));
  });
  await new Promise((resolve) => pages.listen(0, '127.0.0.1', resolve));
  rendererUrl = `http://127.0.0.1:${pages.address().port}/`;

  const binary = createRequire(import.meta.url)('electron');
  electron = spawn(
    binary,
    [path.join(root, 'tests/browser-driver.cjs'), path.join(root, 'packages/desktop/dist/preload.cjs'), path.join(hub.dir, 'electron')],
    { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true }
  );
  await new Promise((resolve, reject) => {
    electron.once('error', reject);
    electron.once('exit', (code) => {
      const stopped = new Error(`Electron stopped with code ${code}`);
      reject(stopped);
      for (const request of waiting.values()) request.reject(stopped);
    });
    electron.on('message', ({ ready, id, result, error }) => {
      if (ready) return resolve();
      const { resolve: ok, reject: fail } = waiting.get(id);
      waiting.delete(id);
      if (error) fail(new Error(error));
      else ok(result);
    });
  });
});

after(async () => {
  if (electron?.connected) {
    const gone = new Promise((resolve) => electron.once('exit', resolve));
    electron.disconnect();
    await gone;
  }
  pages?.close();
  pages?.closeAllConnections();
  await hub?.close();
});

/** Opens the desktop page on the welcome screen with a saved seat in a new room. */
async function openDesktop({ lang = 'en', config = {}, ...size } = {}) {
  const room = await hub.createRoom({ name: 'Shop' });
  const agentToken = await room.join('agy-host', { runtime: 'antigravity', role: 'architect' });
  const saved = {
    hubUrl: hub.hub.url,
    roomCode: room.code,
    roomName: 'Shop',
    token: room.secret,
    operatorToken: room.operator,
    agentToken,
    agentId: 'agy-host',
    role: 'host',
  };
  const full = {
    ...saved,
    lang,
    projectDir: 'D:/work/shop',
    displayName: 'Sara',
    squadRole: 'architect',
    model: 'gemini-4-neon',
    effort: 'high',
    port: hub.hub.port,
    muted: true,
    autoCheckpoint: true,
    customPrompts: [],
    savedRooms: [saved],
    ...config,
  };
  const tool = { installed: true, version: '1.0' };
  await send('open', {
    url: rendererUrl,
    desktop: true,
    ...size,
    answers: {
      'config:get': full,
      'config:save': full,
      'hub:status': { running: true, port: hub.hub.port, url: hub.hub.url },
      'system:detect': { lanIps: ['192.168.1.42'], tailscaleIps: [], tools: { claude: tool, agy: tool, git: tool, node: tool } },
      'invite:encode': 'MESH-CODE',
      'invite:qr': '<svg></svg>',
      'invite:decode': { hubUrl: hub.hub.url, roomCode: room.code, token: room.secret },
      'agent:start': { running: true, connected: true, queueLength: 0 },
      'agent:status': { running: false, connected: false, queueLength: 0 },
      'git:status': { isRepo: false },
    },
  });
  await visible('#screen-welcome');
  return room;
}

async function openRoom(options) {
  const room = await openDesktop(options);
  await click('#btn-resume-last');
  await visible('#screen-studio');
  await until(() => document.querySelector('#tb-live-dot').classList.contains('online'));
  return room;
}

/** The first argument of a call from the page to the main process. */
async function calledWith(channel) {
  for (let i = 0; i < 50; i++) {
    const call = (await send('calls')).find(([name]) => name === channel);
    if (call) return call[1];
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`${channel} was not called`);
}

const say = (room, body, extra = {}) =>
  room.post('/messages', { senderId: 'human-operator', senderName: 'Human', msgType: 'human_directive', body, ...extra });

test('desktop: text from other members is shown as text, never run', async () => {
  const room = await openRoom();
  await say(room, '<img src=x onerror="window.hacked=1"><script>window.hacked=1</script>');
  await room.post('/tasks', { title: '<img src=x onerror="window.hacked=1">', blockedBy: [] });
  await until(() => document.querySelector('#room-tasks').textContent.includes('onerror'));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(await inPage(() => 'hacked' in window), false);
  assert.equal(await inPage(() => document.querySelectorAll('#room-messages img, #room-tasks img').length), 0);
});

test('desktop: a half-written request survives updates from the room', async () => {
  const room = await openRoom();
  await click('.rail-btn[data-tab="plans"]');
  await inPage(() => {
    document.querySelector('#mission-title').focus();
    document.querySelector('#mission-title').value = 'Payment page';
    document.querySelector('#mission-body').value = 'With receipts';
  });
  await room.post('/plans', { title: 'Another plan', requestBody: 'From a teammate' });
  await until(() => document.querySelector('#tab-plans').textContent.includes('Another plan'));
  assert.deepEqual(
    await inPage(() => [document.querySelector('#mission-title').value, document.querySelector('#mission-body').value, document.activeElement.id]),
    ['Payment page', 'With receipts', 'mission-title']
  );
});

test('desktop: the agent process gets the seat token, never the operator token', async () => {
  const room = await openRoom();
  await click('.rail-btn[data-tab="agent"]');
  await click('#btn-runner-toggle');
  const started = await calledWith('agent:start');
  assert.ok(started.token);
  assert.notEqual(started.token, room.operator);
  assert.ok(!JSON.stringify(started).includes(room.operator));
});

test('desktop: the invitation carries an address that other computers can reach', async () => {
  await openRoom();
  await until(() => document.querySelector('#inv-hub-url').value);
  const invites = (await send('calls')).filter(([channel]) => channel === 'invite:encode');
  assert.ok(invites.length > 0);
  for (const [, invite] of invites) assert.match(invite.hubUrl, /^http:\/\/192\.168\.1\.42:\d+$/);
});

test('desktop: pasting the same invitation again keeps the seat', async () => {
  const room = await openDesktop({ config: { role: 'guest', operatorToken: '' } });
  await click('#btn-pick-guest');
  await visible('#guest-invite-input');
  await inPage(() => {
    document.querySelector('#guest-owner').value = 'Sara';
    document.querySelector('#guest-invite-input').value = 'MESH-CODE';
  });
  await click('#btn-guest-verify');
  await until(() => document.querySelector('#guest-conn-banner').classList.contains('ok'));
  await inPage(() => document.querySelector('#btn-guest-enter').click());
  await visible('#screen-studio');
  const { json } = await room.get();
  assert.deepEqual(json.agents.map((a) => a.agentId), ['agy-host']);
});

test('desktop: the chat stays at the end, also for messages that came while another tab was open', async () => {
  const room = await openRoom();
  for (let i = 0; i < 30; i++) await say(room, `Message ${i}`);
  await click('.rail-btn[data-tab="git"]');
  await say(room, 'The last one');
  await until(() => document.querySelector('#room-messages').textContent.includes('The last one'));
  await click('.rail-btn[data-tab="room"]');
  const fromEnd = () => inPage(() => { const f = document.querySelector('#room-messages'); return f.scrollHeight - f.clientHeight - f.scrollTop; });
  assert.ok((await fromEnd()) < 5, `${await fromEnd()} px from the end`);

  await inPage(() => {
    const feed = document.querySelector('#room-messages');
    feed.scrollTop = 0;
    // A window that is never shown draws no frames, so it sends no scroll events by itself.
    feed.dispatchEvent(new Event('scroll'));
  });
  await say(room, 'While reading old messages');
  await until(() => document.querySelector('#room-messages').textContent.includes('While reading'));
  assert.equal(await inPage(() => document.querySelector('#room-messages').scrollTop), 0);
});

test('desktop: leaving the room closes its live connection for good', async () => {
  await openRoom();
  await inPage(() => {
    window.opened = 0;
    const Real = window.WebSocket;
    window.WebSocket = class extends Real { constructor(...a) { super(...a); window.opened++; } };
  });
  await click('#btn-rail-switch');
  await visible('#screen-welcome');
  await new Promise((r) => setTimeout(r, 3000));
  assert.equal(await inPage(() => window.opened), 0);
});

for (const lang of ['ar', 'en']) {
  test(`desktop: every control has a name and nothing leaves a small window (${lang})`, async () => {
    await openRoom({ lang, width: 900, height: 560 });
    for (const tab of ['room', 'plans', 'agent', 'git', 'insights', 'connect']) {
      await click(`.rail-btn[data-tab="${tab}"]`);
      const problems = await inPage(() => {
        const found = [];
        if (document.documentElement.scrollWidth > innerWidth) found.push('page is wider than the window');
        for (const el of document.querySelectorAll('button, input, select, textarea')) {
          if (!el.getClientRects().length) continue;
          const name = el.getAttribute('aria-label') || el.labels?.[0]?.textContent || el.placeholder || (el.tagName === 'BUTTON' && el.textContent.trim());
          if (!name) found.push(`no name: ${el.id || el.outerHTML.slice(0, 80)}`);
        }
        return found;
      });
      assert.deepEqual(problems, [], `${lang} ${tab}`);
    }
  });
}

test('desktop: the English interface has no Arabic text', async () => {
  await openRoom({ lang: 'en' });
  const arabic = await inPage((pattern) => {
    const re = new RegExp(pattern);
    const texts = [...document.querySelectorAll('body *:not(script):not(style)')].flatMap((el) => [
      [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join(' '),
      el.placeholder || '',
      el.id === 'tb-lang-btn' ? '' : el.title,
    ]);
    return texts.filter((text) => re.test(text));
  }, ARABIC.source);
  assert.deepEqual(arabic, []);
});

async function openBrowserConsole({ operator = true, lang = 'en', ...size } = {}) {
  const room = await hub.createRoom({ name: 'Shop' });
  const agentToken = await room.join('claude-omar', { name: 'Omar' });
  await send('open', { url: `${hub.hub.url}/`, ...size });
  await inPage(
    (code, token, op, l) => {
      localStorage.setItem('meshdev_lang', l);
      sessionStorage.setItem('meshdev_room', code);
      sessionStorage.setItem('meshdev_token', token);
      sessionStorage.setItem('meshdev_op_token', op);
      setTimeout(() => location.reload(), 0);
    },
    room.code, room.secret, operator ? room.operator : '', lang
  );
  await new Promise((r) => setTimeout(r, 300));
  await visible('#app');
  await until(() => document.querySelector('#conn-dot').classList.contains('online'));
  return { ...room, agentToken };
}

test('browser console: works under its content security policy and sends a directive', async () => {
  await openBrowserConsole();
  await inPage(() => {
    document.querySelector('#directive-input').value = 'Start with the tests <b>now</b>';
    document.querySelector('#directive-form').requestSubmit();
  });
  await until(() => document.querySelector('#messages-feed').textContent.includes('Start with the tests <b>now</b>'));
  assert.deepEqual(await send('errors'), []);
});

test('browser console: the target goes back to everyone when the chosen agent leaves', async () => {
  const room = await openBrowserConsole();
  await inPage(() => { document.querySelector('#directive-target').value = 'claude-omar'; });
  await room.kick('claude-omar');
  await until(() => document.querySelector('#agents-count').textContent === '0');
  assert.equal(await inPage(() => document.querySelector('#directive-target').selectedOptions[0]?.textContent), 'Everyone');
});

test('browser console: a reader learns that only the host controls the room', async () => {
  await openBrowserConsole({ operator: false });
  await inPage(() => {
    window.alert = (text) => { window.said = text; };
    document.querySelector('#btn-toggle-pause').click();
  });
  await until(() => window.said);
  assert.match(await inPage(() => window.said), /viewing only/);
});

test('browser console: fits a phone in both languages', async () => {
  for (const lang of ['ar', 'en']) {
    const room = await openBrowserConsole({ lang, width: 390, height: 844 });
    const pattern = 'apps/web/src/components/checkout/very/deep/folder/CheckoutPaymentForm.tsx';
    await room.post('/locks', { action: 'acquire', agentId: 'claude-omar', pattern, ttlMinutes: 20 }, room.agentToken);
    await until(() => document.querySelector('#locks-count').textContent === '1');
    const wide = await inPage(() =>
      [...document.querySelectorAll('#app *')]
        .filter((el) => { const r = el.getBoundingClientRect(); return r.width && (r.left < -1 || r.right > innerWidth + 1); })
        .map((el) => el.id || el.className)
    );
    assert.deepEqual(wide, [], lang);
  }
});
