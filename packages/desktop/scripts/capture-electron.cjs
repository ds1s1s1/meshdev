const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const cfgPath = process.argv[2];
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
process.env.MESHDEV_CAPTURE_CFG = JSON.stringify({ ...cfg, initialLang: 'en' });

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForDom(win, predicateJs, label, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const ok = await win.webContents.executeJavaScript(`Boolean(${predicateJs})`);
    if (ok) return;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for DOM condition: ${label}`);
}

async function settleAndCapture(win, filename) {
  await win.webContents.executeJavaScript(
    'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 250))))'
  );
  const img = await win.webContents.capturePage();
  const full = path.join(cfg.outDir, filename);
  fs.writeFileSync(full, img.toPNG());
  console.log('Captured:', filename, fs.statSync(full).size, 'bytes');
}

app.whenReady().then(async () => {
  const rendererPath = path.resolve(__dirname, '../renderer/index.html');
  const preloadPath = path.resolve(__dirname, 'capture-preload.cjs');

  const win = new BrowserWindow({
    width: 1400,
    height: 880,
    frame: false,
    show: true,
    paintWhenInitiallyHidden: true,
    backgroundColor: '#080A0F',
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  await win.loadFile(rendererPath);
  await waitForDom(
    win,
    `document.documentElement.dir === 'ltr' && !document.getElementById('screen-welcome').classList.contains('hidden')`,
    'welcome EN'
  );
  await settleAndCapture(win, '01-welcome-en.png');

  // 2. Welcome AR (RTL)
  await win.webContents.executeJavaScript(`document.getElementById('tb-lang-btn').click();`);
  await waitForDom(
    win,
    `document.documentElement.dir === 'rtl' && document.documentElement.lang === 'ar'`,
    'welcome AR'
  );
  await settleAndCapture(win, '02-welcome-ar.png');

  // Switch back to EN for studio tour shots
  await win.webContents.executeJavaScript(`document.getElementById('tb-lang-btn').click();`);
  await waitForDom(
    win,
    `document.documentElement.dir === 'ltr' && document.documentElement.lang === 'en'`,
    'switch back to EN'
  );

  // 3. Studio Room (5-agent Squad Stage, live chat, DAG tasks, file locks)
  await win.webContents.executeJavaScript(`document.getElementById('btn-resume-last').click();`);
  await waitForDom(
    win,
    `!document.getElementById('screen-studio').classList.contains('hidden') && document.querySelectorAll('#squad-stage .squad-card').length >= 5 && document.querySelectorAll('#room-messages .msg-card').length >= 5`,
    'studio room populated'
  );
  await settleAndCapture(win, '03-studio-room.png');

  // 4. Plan Studio
  await win.webContents.executeJavaScript(`document.querySelector('.rail-btn[data-tab="plans"]').click();`);
  await waitForDom(
    win,
    `!document.getElementById('tab-plans').classList.contains('hidden') && document.querySelectorAll('#tab-plans .slice-row').length >= 4`,
    'plan studio populated'
  );
  await settleAndCapture(win, '04-plan-studio.png');

  // 5. Git & Visual Diff Review (expanded green/red diff)
  await win.webContents.executeJavaScript(`document.querySelector('.rail-btn[data-tab="git"]').click();`);
  await waitForDom(
    win,
    `!document.getElementById('tab-git').classList.contains('hidden') && Boolean(document.querySelector('[data-diff-branch="mesh/omar/T2"]'))`,
    'git tab loaded'
  );
  await win.webContents.executeJavaScript(`document.querySelector('[data-diff-branch="mesh/omar/T2"]').click();`);
  await waitForDom(
    win,
    `document.querySelectorAll('#diff-container .diff-add').length > 0`,
    'git diff rendered'
  );
  await settleAndCapture(win, '05-git-review.png');

  // 6. Insights, Memory & Connection Doctor (8/8 OK)
  await win.webContents.executeJavaScript(`document.querySelector('.rail-btn[data-tab="insights"]').click();`);
  await waitForDom(
    win,
    `!document.getElementById('tab-insights').classList.contains('hidden') && Boolean(document.getElementById('ins-run-doctor'))`,
    'insights tab loaded'
  );
  await win.webContents.executeJavaScript(`document.getElementById('ins-run-doctor').click();`);
  await waitForDom(
    win,
    `document.querySelectorAll('#tab-insights .check-row').length >= 13`,
    'doctor 8 checks + 5 member rows rendered'
  );
  await settleAndCapture(win, '06-insights-doctor.png');

  win.destroy();
  app.quit();
}).catch((err) => {
  console.error('CAPTURE_FAILED:', err);
  process.exit(1);
});
