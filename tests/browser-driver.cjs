// Runs inside Electron for tests/ui.test.mjs: opens pages in windows that are never shown.
// The desktop page gets the real preload; the main process behind it is replaced by fixed answers.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');

const [preload, userData] = process.argv.slice(-2);
app.setPath('userData', userData);
app.disableHardwareAcceleration();

let answers = {};
let calls = [];
let win = null;

const actions = {
  async open({ url, desktop, width = 1280, height = 800, answers: given = {} }) {
    win?.destroy();
    answers = given;
    calls = [];
    const errors = [];
    win = new BrowserWindow({
      show: false,
      width,
      height,
      useContentSize: true,
      webPreferences: { preload: desktop ? preload : undefined, contextIsolation: true, sandbox: true, backgroundThrottling: false },
    });
    win.errors = errors;
    win.webContents.on('render-process-gone', () => app.exit(1));
    win.webContents.on('console-message', (event) => event.level === 'error' && errors.push(event.message));
    await win.loadURL(url);
  },
  evaluate: ({ code }) => win.webContents.executeJavaScript(code, true),
  calls: () => calls,
  errors: () => win.errors,
};

app.whenReady().then(() => {
  for (const [, channel] of fs.readFileSync(preload, 'utf8').matchAll(/invoke\("([^"]+)"/g)) {
    ipcMain.handle(channel, (_event, ...args) => {
      calls.push([channel, ...args]);
      return answers[channel];
    });
  }
  process.on('message', async ({ id, action, ...args }) => {
    try {
      process.send({ id, result: await actions[action](args) });
    } catch (err) {
      process.send({ id, error: err.message });
    }
  });
  process.send({ ready: true });
}).catch((err) => {
  console.error(err);
  app.exit(1);
});
app.on('window-all-closed', () => {});
process.on('disconnect', () => app.exit(0));
