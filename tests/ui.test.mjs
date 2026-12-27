import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startTestHub } from './helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

async function openPage({ lang = 'en', name = 'Sara', ...size } = {}) {
  const room = await hub.createRoom({ name: 'Shop' });
  const agentToken = await room.join('claude-omar', { name: 'Omar' });
  await send('open', { url: `${hub.hub.url}/#${room.code}.${room.secret}`, ...size });
  await inPage((l) => {
    sessionStorage.removeItem('entered');
    localStorage.setItem('lang', l);
    setTimeout(() => location.reload(), 0);
  }, lang);
  await new Promise((r) => setTimeout(r, 300));
  await visible('.start');
  assert.equal(await inPage(() => location.hash), '', 'the invite stays in the address bar');
  await inPage((n) => {
    document.querySelector('#name').value = n;
    document.querySelector('.start').requestSubmit();
  }, name);
  await until(() => document.querySelector('.agents li'));
  return { ...room, agentToken };
}

const write = (text) =>
  inPage((body) => {
    document.querySelector('.write textarea').value = body;
    document.querySelector('.write').requestSubmit();
  }, text);

test('phone page: opens from the invite link under its content security policy, and text stays text', async () => {
  const room = await openPage();
  await write('Start with the tests <b>now</b>');
  await until(() => document.querySelector('article.mine')?.textContent.includes('Start with the tests <b>now</b>'));
  await room.post('/messages', { msgType: 'reply', senderId: 'claude-omar', body: '**Done** in `a.js`\n\n```js\n<img src=x onerror=alert(1)>\n```' }, room.agentToken);
  await until(() => document.querySelector('article pre')?.textContent === '<img src=x onerror=alert(1)>');
  await room.post('/agents/claude-omar/stream', { turnId: 't', seq: 1, phase: 'writing' }, room.agentToken);
  await visible('.agents .working');
  await room.post('/agents/claude-omar/stream', { turnId: 't', seq: 2, phase: 'end' }, room.agentToken);
  await visible('.agents .ready');
  assert.equal(await inPage(() => document.querySelectorAll('article img').length), 0);
  assert.equal(await inPage(() => document.querySelector('article b').textContent), 'Done');
  assert.deepEqual(await send('errors'), []);
});

test('phone page: a cancelled invite says so and leaves the room', async () => {
  const room = await openPage();
  hub.hub.engine.renewInvite(room.code);
  await visible('.start');
  assert.match(await inPage(() => document.querySelector('.start .error').textContent), /no longer works/);
  await inPage(() => {
    document.querySelector('#invite').value = 'MESH1:broken';
    document.querySelector('.start').requestSubmit();
  });
  assert.match(await inPage(() => document.querySelector('.start .error').textContent), /not complete/);
});

test('phone page: fits a phone in both languages', async () => {
  for (const lang of ['ar', 'en']) {
    const room = await openPage({ lang, width: 390, height: 844 });
    await room.post('/messages', { msgType: 'reply', senderId: 'claude-omar', body: `apps/web/src/components/checkout/very/deep/folder/${'CheckoutPaymentForm'.repeat(5)}.tsx` }, room.agentToken);
    await until(() => document.querySelector('article'));
    const wide = await inPage(() =>
      [...document.querySelectorAll('body *')]
        .filter((el) => { const r = el.getBoundingClientRect(); return r.width && (r.left < -1 || r.right > innerWidth + 1); })
        .map((el) => el.tagName + el.className)
    );
    assert.deepEqual(wide, [], lang);
    assert.equal(await inPage(() => document.documentElement.dir), lang === 'ar' ? 'rtl' : 'ltr');
  }
});
