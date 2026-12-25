import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startTestHub } from './helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARABIC = /[\u0600-\u06FF]/;

let hub;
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
  const binary = createRequire(import.meta.url)('electron');
  electron = spawn(
    binary,
    [path.join(root, 'tests/browser-driver.cjs'), path.join(hub.dir, 'electron')],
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
  await hub?.close();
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
