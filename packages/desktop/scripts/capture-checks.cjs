/** Uses the interface the way a person does, against the real hub, and collects what does not work. */
const assert = require('node:assert/strict');

module.exports = async ({ Page, cfg, problems, sleep, BIG }) => {
  let page;
  const open = async (room, lang = 'en', size = BIG, mock = {}) => {
    page?.close();
    page = await Page.open(lang, 'dark', size, { room, ...mock });
    await page.enter();
  };
  const text = (selector) => page.run(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`);
  const until = async (what, test) => {
    for (let i = 0; i < 150; i++) {
      if (await test()) return;
      await sleep(40);
    }
    throw new Error(`did not happen: ${what}`);
  };
  const snapshot = () => page.hub('', undefined, 'GET');
  const messages = async () => (await page.hub('/messages?limit=100', undefined, 'GET')).messages;
  const hubSwitch = (wanted) =>
    new Promise((resolve) => {
      process.once('message', resolve);
      process.send(wanted);
    });
  const inBox = () => page.run(`document.querySelector('.composer textarea').value`);
  const top = () => page.run(`document.querySelector('.chat-scroll').scrollTop`);
  const calls = (name) => page.run(`mock.calls().filter((c) => c[0] === '${name}')`);

  const checks = {
    'a message sent with Enter reaches the hub and shows up': async () => {
      await open('empty');
      await page.type('Explain the project to me');
      await page.key('Enter', ['shift']);
      await page.type('and how to run it');
      assert.equal(await inBox(), 'Explain the project to me\nand how to run it');
      await page.key('Enter');
      await until('the message on screen', async () => (await text('.entry.mine .bubble')).includes('how to run it'));
      const sent = (await messages()).at(-1);
      assert.equal(sent.msgType, 'human_directive');
      assert.equal(sent.senderId, `human:${page.room.ownerName}`);
      assert.equal(sent.targetAgent, null);
      await until('an empty box', async () => (await inBox()) === '');
    },
    'the @ list works by keyboard and picks who gets the message': async () => {
      await page.type('@');
      await page.wait('.mentions:not([hidden]) [role=option]');
      assert.equal(await page.run(`document.querySelectorAll('.mentions [role=option]').length`), 3);
      await page.key('Down');
      await page.key('Enter');
      const box = await inBox();
      assert.match(box, /^@Antigravity $/);
      assert.match(await text('.to-btn'), /Antigravity/);
      await page.type('look at the tests');
      await page.key('Enter');
      await until('the message on the hub', async () => (await messages()).at(-1).targetAgent === page.data.ids.agy);
      await page.type('@every');
      await page.key('Tab');
      await page.type('stand by');
      await page.key('Enter');
      await until('the message to all', async () => (await messages()).at(-1).targetAgent === 'all');
    },
    'text that looks like code stays text': async () => {
      const body = '<img src=x onerror="window.hacked=1"> <script>window.hacked=1</script> [press](javascript:window.hacked=1) <b>bold</b>\n\n```html\n<iframe src="https://example.com"></iframe>\n```';
      await page.hub('/messages', { msgType: 'reply', senderId: page.data.ids.mine, body });
      await until('the reply', async () => (await text('.chat-list')).includes('onerror='));
      await sleep(200);
      assert.equal(await page.run(`window.hacked ?? null`), null);
      assert.equal(await page.run(`document.querySelectorAll('.chat-list img, .chat-list script, .chat-list iframe, .chat-list b, .chat-list a[href^="javascript"]').length`), 0);
    },
    'an old piece of a stream is ignored and the final answer takes its place': async () => {
      const { mine } = page.data.ids;
      await page.stream(mine, { turnId: 't1', seq: 5, phase: 'writing', text: 'Second version of the text' });
      await page.wait('.live .md');
      await page.stream(mine, { turnId: 't1', seq: 3, phase: 'writing', text: 'First' });
      await sleep(150);
      assert.match(await text('.live .md'), /Second version/);
      const before = await page.run(`document.querySelector('.live .md').getBoundingClientRect().top`);
      await page.hub('/messages', { msgType: 'reply', senderId: mine, body: 'Second version of the text' });
      await until('the final answer', () => page.run(`!document.querySelector('.live')`));
      const after = await page.run(`[...document.querySelectorAll('.entry.answer .md')].at(-1).getBoundingClientRect().top`);
      assert.ok(Math.abs(after - before) < 2, `the answer moved from ${before} to ${after}`);
      await page.stream(mine, { turnId: 't1', seq: 9, phase: 'writing', text: 'Late piece' });
      await sleep(150);
      assert.equal(await page.run(`document.querySelectorAll('.live').length`), 0);
    },
    'reading old messages is not disturbed by new ones': async () => {
      await open('busy');
      await page.wait('.entry');
      await sleep(200);
      page.win.webContents.sendInputEvent({ type: 'mouseWheel', x: 650, y: 400, deltaX: 0, deltaY: 300 });
      await until('scrolled up', () => page.run(`!document.querySelector('.jump').hidden`));
      await sleep(300);
      const before = await top();
      for (let i = 1; i <= 20; i++) await page.stream(page.data.ids.agy, { turnId: 't2', seq: i, phase: 'writing', text: 'A long line of text for the answer.\n\n'.repeat(i) });
      await page.hub('/messages', { msgType: 'reply', senderId: page.data.ids.mine, body: 'Something new' });
      await until('the count on the button', async () => /1 new/.test(await text('.jump')));
      assert.equal(await top(), before);
      await page.click('.jump');
      await sleep(100);
      assert.ok(await page.run(`(() => { const s = document.querySelector('.chat-scroll'); return s.scrollHeight - s.scrollTop - s.clientHeight < 2; })()`), 'the button did not reach the end');
      assert.ok(await page.run(`document.querySelector('.jump').hidden`));
    },
    'a permission is answered by keyboard, and the next one is not approved by a second Enter': async () => {
      const ask = (id, title) => ({ id, key: '', roomCode: page.room.roomCode, agentId: page.data.ids.mine, kind: 'command', title, detail: '' });
      await page.emit('permission', ask('p1', 'npm test'));
      await page.emit('permission', ask('p2', 'del /s /q build'));
      await page.wait('.ask');
      await page.run(`document.querySelector('.ask .btn.primary').focus()`);
      await page.key('Enter');
      await until('the second card', async () => (await text('.ask .command')) === 'del /s /q build');
      await page.key('Enter');
      await sleep(150);
      assert.deepEqual(await calls('answerPermission'), [['answerPermission', 'p1', 'allow']]);
      await page.run(`[...document.querySelectorAll('.ask .btn')].at(-1).click()`);
      await until('no card', () => page.run(`!document.querySelector('.ask')`));
      assert.deepEqual((await calls('answerPermission')).at(-1), ['answerPermission', 'p2', 'deny']);
    },
    'stop everyone, then continue': async () => {
      await page.click('.btn.stop');
      await page.wait('.notice.stopped');
      const state = () => snapshot().then((s) => s.room.emergencyStopped);
      assert.equal(await state(), true);
      assert.equal((await calls('interruptAgent')).length, 2);
      await page.click('.notice.stopped .btn');
      await until('running again', async () => (await state()) === false && (await page.run(`!document.querySelector('.notice.stopped')`)));
    },
    'the command menu opens by keyboard, runs a command and finds a message': async () => {
      await open('busy');
      const closed = () => until('a closed menu', () => page.run(`!document.querySelector('.palette')`));
      const planFirst = () => page.run(`document.querySelector('.plan-btn').getAttribute('aria-pressed')`);
      await page.key('K', ['control']);
      await page.wait('.palette [role=option]');
      await page.type('plan first');
      await page.key('Enter');
      await closed();
      assert.equal(await planFirst(), 'true');
      await page.key('P', ['control']);
      assert.equal(await planFirst(), 'false');
      await page.key('F', ['control']);
      await page.wait('.palette');
      await page.type('applyDiscount');
      await until('a message', () => page.run(`[...document.querySelectorAll('.palette [role=option]')].some((o) => o.textContent.includes('applyDiscount'))`));
      await page.key('Enter');
      await closed();
    },
    'a dropped file and "plan first" go with the message, and the chat hides the instruction': async () => {
      await open('empty');
      await page.run(`(() => { const d = new DataTransfer(); d.items.add(new File(['a,b'], 'prices.csv')); document.querySelector('.room').dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true })); })()`);
      await page.wait('.chips li');
      await page.click('.plan-btn');
      await page.type('Use these prices');
      await page.key('Enter');
      await until('the message on the hub', async () => /Use these prices/.test((await messages()).at(-1)?.body));
      const { body } = (await messages()).at(-1);
      assert.match(body, /prices\.csv/);
      assert.match(body, /mesh_plan/);
      await until('the message on screen', async () => (await text('.chat-list')).includes('Use these prices'));
      assert.doesNotMatch(await text('.chat-list'), /mesh_plan/);
      assert.equal(await page.run(`document.querySelectorAll('.chips li').length`), 0);
    },
    'an approved plan starts': async () => {
      await open('plan');
      await page.click('.plan .btn.primary');
      await until('the plan running', async () => (await snapshot()).plans[0].status === 'executing');
      await page.wait('.task');
      assert.equal(await page.run(`document.querySelectorAll('.plan .card-actions .btn.primary').length`), 0);
    },
    'opening a room of 5,000 messages, reading back and typing stay fast': async () => {
      const started = Date.now();
      await open('long');
      await page.wait('.entry');
      const opened = Date.now() - started;
      await page.run(`window.slow = []; new PerformanceObserver((l) => slow.push(...l.getEntries().map((e) => Math.round(e.duration)))).observe({ type: 'longtask' });`);
      for (let i = 0; i < 50; i++) {
        await page.run(`document.querySelector('.chat-scroll').scrollTop = 0`);
        await sleep(60);
      }
      const rows = await page.run(`document.querySelectorAll('.chat-list article').length`);
      assert.ok(rows > 600, `only ${rows} messages were loaded`);
      await page.run(`document.querySelector('.composer textarea').focus()`);
      const typing = Date.now();
      await page.type('a');
      await page.run('new Promise((r) => requestAnimationFrame(r))');
      const typed = Date.now() - typing - 60;
      const slow = await page.run('Math.max(0, ...slow)');
      console.log(`  opened in ${opened} ms, ${rows} rows after reading back, longest pause ${slow} ms, a key took ${typed} ms`);
      assert.ok(slow < 200, `the page froze for ${slow} ms`);
      await page.click('.jump');
      await sleep(200);
      assert.ok((await page.run(`document.querySelectorAll('.chat-list article').length`)) <= 320, 'old rows were not removed');
    },
    'without the hub the text stays, and the room comes back by itself': async () => {
      await open('busy');
      await hubSwitch('hub-off');
      await page.type('Do not lose this');
      await page.key('Enter');
      await page.wait('.composer .form-error:not([hidden])');
      assert.equal(await inBox(), 'Do not lose this');
      await page.wait('.connection:not([hidden])');
      await hubSwitch('hub-on');
      await page.wait('.connection[hidden]');
      await page.key('Enter');
      await until('the message on the hub', async () => (await messages()).at(-1).body === 'Do not lose this');
      await page.type('A draft for later');
      await page.run(`document.querySelector('.room-menu').click()`);
      await page.wait('.menu [role=menuitem]');
      await page.run(`[...document.querySelectorAll('.menu [role=menuitem]')].at(-1).click()`);
      await page.wait('.start-form');
      await page.enter();
      assert.equal(await inBox(), 'A draft for later');
    },
    'a friend in the room can write and stop only their own agent': async () => {
      await open('guest');
      await page.wait('.entry');
      assert.equal(await page.run(`document.querySelectorAll('.work .task .btn, .people-foot .btn').length`), 0, 'a friend sees controls of the host');
      await page.type('Hello from Omar');
      await page.key('Enter');
      await until('the message as my own', async () => /Hello from Omar/.test(await page.run(`[...document.querySelectorAll('.entry.mine')].at(-1)?.textContent ?? ''`)));
      await page.click('.btn.stop');
      await until('one agent stopped', async () => (await calls('interruptAgent')).length === 1);
      assert.equal(await page.run(`Boolean(document.querySelector('.notice.stopped'))`), false);
      await page.shot('guest');
    },
    'settings are saved, and the language changes at once': async () => {
      await open('busy');
      await page.click('.room .titlebar button:has(.icon-settings)');
      await page.wait('.settings input[inputmode=numeric]');
      await page.run(`(() => { const n = document.querySelector('.settings input[inputmode=numeric]'); n.value = '٢٥'; n.dispatchEvent(new Event('change')); })()`);
      await until('the limit on the hub', async () => (await snapshot()).room.turnBudget === 25);
      await page.run(`[...document.querySelectorAll('.settings [role=radio]')].find((r) => r.textContent === 'Light').click()`);
      assert.equal(await page.run('document.documentElement.dataset.theme'), 'light');
      await page.run(`[...document.querySelectorAll('.settings [role=radio]')].find((r) => r.textContent === 'العربية').click()`);
      await until('Arabic', () => page.run(`document.documentElement.dir === 'rtl' && document.querySelector('.settings h1').textContent === 'الإعدادات'`));
      await page.click('.back');
      await page.wait('.room .composer');
    },
    'a first run by keyboard: folder, then start': async () => {
      page.close();
      page = await Page.open('en', 'dark', BIG, { room: 'empty', rooms: [] });
      await page.click('button[type=submit]');
      await page.wait('.start-status .form-error');
      await page.click('.folder');
      await page.wait('.folder.chosen');
      await page.click('button[type=submit]');
      await page.wait('.room .composer');
      const [[, input]] = await calls('createRoom');
      assert.equal(input.projectDir, 'C:/projects/coffee-shop');
      assert.equal(await page.run('document.activeElement.tagName'), 'TEXTAREA');
    },
    'when a room cannot open, the start screen says why': async () => {
      page.close();
      page = await Page.open('en', 'dark', BIG, { room: 'busy', fail: { openRoom: 'The folder C:/projects/coffee-shop is gone.' } });
      await page.click('.recent-room');
      await page.wait('.start-status .form-error');
      assert.match(await text('.start-status .form-error'), /is gone/);
    },
  };

  const wanted = new RegExp(cfg.only[1] ?? '');
  for (const [name, check] of Object.entries(checks)) {
    if (!wanted.test(name)) continue;
    try {
      await check();
      console.log('ok  ', name);
    } catch (err) {
      console.log('FAIL', name);
      problems.push(`${name}: ${err.message.split('\n').slice(0, 12).join(' ')}`);
      await page.shot(`FAIL ${name.slice(0, 40).replace(/\W+/g, ' ')}`).catch(() => undefined);
    }
  }
  page?.close();
};
