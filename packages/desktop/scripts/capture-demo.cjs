/** Plays one short job in the room and saves it as frames for the moving picture in the README. */
const fs = require('node:fs');
const path = require('node:path');

const FPS = 12;
const STORY = {
  en: {
    room: 'Coffee shop',
    ask: 'Add a discount code field to the checkout page',
    split: 'I am building the field in the checkout page, and **Antigravity** writes the price calculation on the server. Then I put both together and test them.',
    handoff: 'Please write `applyDiscount(code, cart)` in `server/pricing.js`. An expired code must come back with a reason we can show.',
    back: 'Done in `server/pricing.js`. It returns `{ total, discount, reason }`, and all 6 tests pass.',
    report: 'The discount field works. I tried it in the browser with these codes:\n\n| Code | Result | Total |\n|---|---|---|\n| `WELCOME10` | 10% off | 40.50 |\n| `SUMMER24` | Refused, expired | 45.00 |\n\n**Left for you:** put your real codes in `data/codes.json`.',
    tasks: ['Discount field in the checkout page', 'Price calculation on the server'],
  },
  ar: {
    room: 'متجر القهوة',
    ask: 'أضيفوا خانة كود خصم في صفحة الدفع',
    split: 'أنا أبني الخانة في صفحة الدفع، و **Antigravity** يكتب حساب السعر في الخادم. بعدها أجمعهم وأجرّب.',
    handoff: 'اكتب `applyDiscount(code, cart)` في `server/pricing.js`. الكود المنتهي لازم يرجع معه سبب نعرضه للزبون.',
    back: 'خلصت في `server/pricing.js`. الدالة ترجع `{ total, discount, reason }`، والاختبارات الستة نجحت.',
    report: 'خانة الخصم شغالة. جربتها في المتصفح بهالأكواد:\n\n| الكود | النتيجة | المجموع |\n|---|---|---|\n| `WELCOME10` | خصم 10% | 40.50 |\n| `SUMMER24` | مرفوض، منتهي | 45.00 |\n\n**باقي عليك:** حط أكوادك الحقيقية في `data/codes.json`.',
    tasks: ['خانة الخصم في صفحة الدفع', 'حساب السعر في الخادم'],
  },
};

module.exports = async ({ Page, cfg, sleep }) => {
  for (const [lang, story] of Object.entries(STORY)) {
    const page = await Page.open(lang, 'dark', [1120, 700], { room: 'empty' });
    const { mine, agy } = page.data.ids;
    await page.hub('/settings', { name: story.room });
    await page.enter();
    await page.wait('.suggestions');

    const dir = path.join(cfg.outDir, lang);
    fs.mkdirSync(dir, { recursive: true });
    let count = 0;
    let last;
    page.win.webContents.setFrameRate(FPS * 2);
    page.win.webContents.on('paint', (_e, _dirty, image) => (last = image.isEmpty() ? last : image));
    page.win.webContents.invalidate();
    const saving = [];
    const camera = setInterval(() => last && saving.push(fs.promises.writeFile(path.join(dir, `${String(count++).padStart(4, '0')}.jpg`), last.toJPEG(96))), 1000 / FPS);

    let turn = 0;
    const work = async (agent, text, targetAgent, msgType = 'reply', step = 9) => {
      const turnId = `demo-${++turn}`;
      let seq = 0;
      const { items } = await page.hub(`/agents/${agent}/inbox/claim`, {});
      await page.runState(agent, { phase: 'writing' });
      for (let end = step; end < text.length + step; end += step) {
        await page.stream(agent, { turnId, seq: ++seq, phase: 'writing', text: text.slice(0, end) });
        await sleep(45);
      }
      await page.hub('/messages', { msgType, senderId: agent, targetAgent, body: text });
      await page.stream(agent, { turnId, seq: ++seq, phase: 'end' });
      await page.hub(`/agents/${agent}/inbox/done`, { messageIds: items.map((m) => m.id) });
      await page.runState(agent, { phase: 'idle' });
    };

    await sleep(700);
    for (const letter of story.ask) {
      await page.win.webContents.insertText(letter);
      await sleep(28);
    }
    await sleep(350);
    await page.key('Enter');
    await page.runState(mine, { phase: 'thinking' });
    await page.stream(mine, { turnId: 'think', seq: 1, phase: 'thinking' });
    await sleep(900);
    await work(mine, story.split);
    for (const [i, title] of story.tasks.entries()) {
      const agentId = [mine, agy][i];
      const { task } = await page.hub('/tasks', { title, assignee: agentId });
      await page.hub(`/tasks/${task.id}/claim`, { agentId });
    }
    await page.hub('/messages', { msgType: 'handoff', senderId: mine, targetAgent: agy, body: story.handoff });
    await sleep(1100);
    await work(agy, story.back, mine);
    await sleep(700);
    await page.runState(mine, { phase: 'waiting' });
    await page.emit('permission', { id: 'p1', key: '', roomCode: page.room.roomCode, agentId: mine, kind: 'command', title: 'npm test -- checkout', detail: '' });
    await page.wait('.ask .btn.primary');
    await sleep(1300);
    await page.run(`document.querySelector('.ask .btn.primary').focus()`);
    await sleep(400);
    await page.key('Enter');
    await sleep(500);
    await work(mine, story.report, undefined, 'reply', 12);
    await sleep(1800);
    await page.run(`document.getElementById('tab-changes').click()`);
    await sleep(600);
    await page.click('.file-row');
    await sleep(2600);
    clearInterval(camera);
    await Promise.all(saving);
    console.log(`${lang}: ${count} frames`);
    page.close();
  }
};
