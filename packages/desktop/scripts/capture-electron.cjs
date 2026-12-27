/** Opens the real interface against the hub that capture-screenshots.mjs started, saves pictures and tries the main actions. */
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, nativeTheme, protocol } = require('electron');

const cfg = JSON.parse(fs.readFileSync(process.argv.at(-1), 'utf8'));
const rendererDir = path.resolve(__dirname, '../renderer');
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const problems = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

protocol.registerSchemesAsPrivileged([{ scheme: 'meshdev', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);

/** Runs in the page: every visible text whose contrast with what is behind it is under 4.5 to 1. */
function faintText() {
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const rgba = (color) => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = ([r, g, b, a], under) => [r, g, b].map((x, i) => x * a + under[i] * (1 - a));
  const behind = (el) => (el ? over(rgba(getComputedStyle(el).backgroundColor), behind(el.parentElement)) : [255, 255, 255]);
  const light = (rgb) => {
    const [r, g, b] = rgb.map((x) => (x / 255 <= 0.04045 ? x / 255 / 12.92 : ((x / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const found = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const el = walker.currentNode.parentElement;
    if (!walker.currentNode.data.trim() || !el.checkVisibility() || el.closest(':disabled, .sr-only, .toast, .missing .avatar')) continue;
    const back = behind(el);
    const [a, b] = [light(back), light(over(rgba(getComputedStyle(el).color), back))].sort((x, y) => y - x);
    const ratio = (a + 0.05) / (b + 0.05);
    if (ratio < 4.5) found.add(`"${walker.currentNode.data.trim().slice(0, 24)}" ${ratio.toFixed(2)}`);
  }
  return [...found].slice(0, 6);
}

class Page {
  static async open(lang, theme, [width, height], { room = 'busy', ...mock } = {}) {
    nativeTheme.themeSource = theme;
    const data = cfg.langs[lang];
    const all = { ...data.mock, room: data.rooms[room], runs: data.runs[room], ...mock };
    const win = new BrowserWindow({
      width,
      height,
      frame: false,
      // Drawn in memory only: a window on screen would interrupt whoever is using this PC.
      show: false,
      skipTaskbar: true,
      focusable: false,
      backgroundColor: '#14161a',
      webPreferences: { offscreen: { deviceScaleFactor: cfg.mode === 'readme' ? 1.5 : 1 }, preload: path.join(__dirname, 'capture-preload.cjs'), sandbox: true, backgroundThrottling: false, additionalArguments: [`--mock=${JSON.stringify(all)}`] },
    });
    const page = new Page(win, data, room);
    win.webContents.on('console-message', (e) => {
      if (e.level === 'error' || e.level === 'warning') problems.push(`console ${e.level}: ${e.message} (${e.sourceId}:${e.lineNumber})`);
    });
    await win.loadURL('meshdev://app/index.html');
    await page.run('localStorage.clear()');
    await win.loadURL('meshdev://app/index.html');
    await page.wait('.start-form');
    return page;
  }

  constructor(win, data, room) {
    Object.assign(this, { win, data, room: data.rooms[room] });
  }

  /** Gives back the value of the last statement. The braces keep names from one call out of the next. */
  run = (js) => this.win.webContents.executeJavaScript(`{ ${js} }`);

  async wait(selector, test = 'true') {
    const until = Date.now() + 8000;
    while (Date.now() < until) {
      if (await this.run(`const el = document.querySelector(${JSON.stringify(selector)}); Boolean(el && ${test});`)) return;
      await sleep(40);
    }
    throw new Error(`Never appeared: ${selector} where ${test}`);
  }

  click = async (selector) => {
    await this.wait(selector);
    await this.run(`document.querySelector(${JSON.stringify(selector)}).click();`);
  };

  key(keyCode, modifiers = []) {
    this.win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    if (keyCode.length === 1 || keyCode === 'Enter') this.win.webContents.sendInputEvent({ type: 'char', keyCode: keyCode === 'Enter' ? '\r' : keyCode, modifiers });
    this.win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    return sleep(25);
  }

  type = (text) => this.win.webContents.insertText(text).then(() => sleep(60));
  emit = (event, payload) => this.run(`mock.emit(${JSON.stringify(event)}, ${JSON.stringify(payload)})`);

  async hub(pathname, body, method = 'POST') {
    const res = await fetch(`${this.room.hubUrl}/api/rooms/${this.room.roomCode}${pathname}`, { method, headers: { Authorization: `Bearer ${this.room.token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(`${pathname}: ${JSON.stringify(data)}`);
    return data;
  }

  stream = (agentId, input) => this.hub(`/agents/${agentId}/stream`, input);
  runState = (agentId, patch) => this.emit('agentState', { ...this.data.runs.busy.find((r) => r.agentId === agentId), roomCode: this.room.roomCode, ...patch });

  async enter() {
    await this.click('.recent-room');
    await this.wait('.room .composer');
    await this.wait('.connection[hidden]');
  }

  /** The busy moment: one agent is writing, the other waits for permission. */
  async enterBusy() {
    await this.enter();
    await this.wait('.entry.answer');
    const { mine, agy } = this.data.ids;
    await this.stream(agy, { turnId: 'shot', seq: Date.now() % 1e9, phase: 'writing', text: this.data.text.live });
    await this.runState(agy, { phase: 'writing' });
    await this.runState(mine, { phase: 'waiting' });
    await this.emit('permission', { id: 'p1', key: '', roomCode: this.room.roomCode, agentId: mine, kind: 'command', title: 'npm test -- checkout', detail: 'command: npm test -- checkout\ndescription: Run the checkout tests' });
    await this.wait('.live .md');
    await this.wait('.ask');
    await sleep(300);
    if (!(await this.run(`document.querySelector('.jump').hidden`))) problems.push('the chat left the bottom by itself');
  }

  async shot(name) {
    await this.run('document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 200)))))');
    const file = path.join(cfg.outDir, `${name}.png`);
    fs.writeFileSync(file, (await this.win.webContents.capturePage()).toPNG());
    // Nothing may be wider than the window, in either direction.
    const wide = await this.run(`[...document.querySelectorAll('body *')].filter((e) => e.checkVisibility() && !e.closest('.diff-code, pre, .table-wrap, .sr-only, .toast') && (e.getBoundingClientRect().right > innerWidth + 1 || e.getBoundingClientRect().left < -1)).slice(0, 3).map((e) => e.className || e.tagName);`);
    if (wide.length > 0) problems.push(`${name}: outside the window: ${wide.join(', ')}`);
    const faint = await this.run(`(${faintText})()`);
    if (faint.length > 0) problems.push(`${name}: text too faint: ${faint.join(', ')}`);
    console.log('saved', path.basename(file));
  }

  close() {
    this.win.destroy();
  }
}

const BIG = [1400, 880];
const SMALL = [900, 600];

const scenes = {
  start: async (page) => page.wait('.tool-state.ok'),
  'start-chosen': async (page) => {
    await page.click('.folder');
    await page.wait('.folder.chosen');
  },
  'start-first': async (page) => page.wait('.example'),
  'start-missing': async (page) => page.wait('.agent-card.missing'),
  'start-join': async (page) => {
    await page.click('[data-mode=join]');
    await page.click('button[type=submit]');
    await page.wait('.start-status .form-error');
  },
  room: async (page) => page.enterBusy(),
  empty: async (page) => {
    await page.enter();
    await page.wait('.suggestions');
  },
  plan: async (page) => {
    await page.enter();
    await page.wait('.plan .card-actions');
  },
  changes: async (page) => {
    await page.enterBusy();
    if (await page.run(`!document.querySelector('.room').classList.contains('with-work')`)) await page.click('.titlebar .icon-btn[aria-pressed]');
    await page.click('#tab-changes');
    await page.wait('.file-row');
  },
  diff: async (page) => {
    await page.enter();
    await page.run(`document.getElementById('tab-changes').click();`);
    await page.click('.file-row');
    await page.wait('.diff-row.add');
  },
  agent: async (page) => {
    await page.enter();
    await page.wait('.person');
    await page.click('.person');
    await page.wait('.agent-panel');
  },
  add: async (page) => {
    await page.enter();
    await page.click('.group-head .icon-btn');
    await page.wait('.choices');
  },
  invite: async (page) => {
    await page.enter();
    await page.click('.people-foot .btn');
    await page.wait('.qr');
  },
  settings: async (page) => {
    await page.enter();
    await page.wait('.entry');
    await page.click('.room .titlebar button:has(.icon-settings)');
    await page.wait('.settings-page');
  },
  'settings-advanced': async (page) => {
    await scenes.settings(page);
    await page.click('.settings .btn:has(.icon-refresh)');
    await page.wait('.checks .ok');
    await page.run(`document.querySelector('.advanced').open = true; document.querySelector('.advanced').scrollIntoView();`);
  },
  mentions: async (page) => {
    await page.enter();
    await page.wait('.entry');
    await page.type('@');
    await page.wait('.mentions:not([hidden])');
  },
  menu: async (page) => {
    await page.enter();
    await page.click('.room-menu');
    await page.wait('.menu');
  },
  palette: async (page) => {
    await page.enter();
    await page.wait('.entry');
    await page.click('.search-btn');
    await page.wait('.palette-item');
  },
  search: async (page) => {
    await scenes.palette(page);
    await page.type('server');
    await page.wait('.palette-item .muted');
  },
  help: async (page) => {
    await page.wait('.start-form');
    await page.click('button:has(> .icon-help)');
    await page.wait('.help-keys');
  },
  untracked: async (page) => {
    await page.enter();
    await page.wait('.notice');
    await page.run(`(() => { const d = new DataTransfer(); d.items.add(new File(['x'], 'menu.png')); d.items.add(new File(['x'], 'prices.csv')); document.querySelector('.room').dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true })); })()`);
    await page.click('.plan-btn');
    await page.wait('.chips li:nth-child(2)');
  },
  trouble: async (page) => {
    await page.enter();
    await page.wait('.person');
    const { mine, agy } = page.data.ids;
    await page.runState(mine, { phase: 'error', error: { code: 'login_required', detail: 'Claude Code is signed out on this PC.' } });
    await page.runState(agy, { phase: 'cooldown', cooldownUntil: new Date(Date.now() + 40 * 60_000).toISOString() });
    await page.click('.person');
    await page.wait('.panel-error');
  },
  limit: async (page) => {
    await page.enter();
    await page.wait('.person');
    const { mine, agy } = page.data.ids;
    await page.hub('/settings', { turnBudget: 2 });
    await page.hub('/messages', { msgType: 'human_directive', senderId: `human:${page.room.ownerName}`, senderName: page.room.ownerName, body: page.data.text.ask });
    for (const [from, to, body] of [[mine, agy, page.data.text.handoff], [agy, mine, page.data.text.answer], [mine, agy, page.data.text.approved]]) {
      await page.hub('/messages', { msgType: 'question', senderId: from, targetAgent: to, body }).catch(() => undefined);
    }
    await page.wait('.notice');
  },
  done: async (page) => {
    await page.enter();
    await page.wait('.task');
    await page.run(`document.querySelectorAll('.work details').forEach((d) => (d.open = true))`);
  },
  confirm: async (page) => {
    await page.enter();
    await page.click('#tab-changes');
    await page.click('.snap .btn');
    await page.wait('.dialog');
  },
  revise: async (page) => {
    await page.enter();
    await page.click('.plan .card-actions .btn:not(.primary)');
  },
  stopped: async (page) => {
    await page.enter();
    await page.wait('.entry');
    await page.click('.btn.stop');
    await page.wait('.notice.stopped');
  },
};

const missing = (data) => ({ ...data.mock.tools, agy: { installed: false, version: '', path: '' }, claude: { ...data.mock.tools.claude, signedIn: false } });
const setups = {
  'start-first': () => ({ rooms: [], prefs: (d) => ({ ...d.mock.prefs, ownerName: '' }) }),
  'start-missing': () => ({ tools: missing }),
  empty: () => ({ room: 'empty' }),
  untracked: () => ({ room: 'empty', untracked: true }),
  plan: () => ({ room: 'plan' }),
  revise: () => ({ room: 'plan' }),
  limit: () => ({ room: 'empty' }),
};

async function picture(name, scene, lang, theme, size) {
  const setup = setups[scene]?.() ?? {};
  for (const [k, v] of Object.entries(setup)) if (typeof v === 'function') setup[k] = v(cfg.langs[lang]);
  const page = await Page.open(lang, theme, size, setup);
  try {
    await scenes[scene](page);
    await page.shot(name);
    if (scene === 'stopped') await page.hub('/resume', {});
  } catch (err) {
    await page.shot(`${name}-FAILED`);
    problems.push(`${name}: ${err.message}`);
  }
  page.close();
}

app.commandLine.appendSwitch('force-device-scale-factor', '1.5');
app.whenReady().then(async () => {
  protocol.handle('meshdev', async (request) => {
    const file = path.join(rendererDir, decodeURIComponent(new URL(request.url).pathname));
    return new Response(await fs.promises.readFile(file), { headers: { 'Content-Type': TYPES[path.extname(file)] } });
  });
  // Without this the app would end when the first page closes.
  app.on('window-all-closed', () => {});

  if (cfg.mode === 'readme') {
    for (const [lang, end] of [['en', ''], ['ar', '-ar']]) {
      await picture(`01-start${end}`, 'start-chosen', lang, 'dark', BIG);
      await picture(`02-room${end}`, 'room', lang, 'dark', BIG);
      await picture(`03-plan${end}`, 'plan', lang, 'dark', BIG);
      await picture(`04-changes${end}`, 'diff', lang, 'dark', BIG);
    }
  } else if (cfg.mode === 'all') {
    for (const spec of cfg.only) {
      const [scene, lang, theme, size] = spec.split(':');
      await picture(spec.replaceAll(':', '_'), scene, lang, theme, size === 'small' ? SMALL : BIG);
    }
  } else if (cfg.mode === 'demo') {
    await require('./capture-demo.cjs')({ Page, cfg, sleep });
  } else {
    await require('./capture-checks.cjs')({ Page, cfg, problems, sleep, BIG });
  }
  for (const p of problems) console.error('PROBLEM', p);
  app.exit(problems.length > 0 ? 1 : 0);
}).catch((err) => {
  console.error(err);
  app.exit(1);
});
