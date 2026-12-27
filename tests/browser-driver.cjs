// Runs inside Electron for tests/ui.test.mjs: opens pages in windows that are never shown.
const { app, BrowserWindow } = require('electron');

app.setPath('userData', process.argv.at(-1));
app.disableHardwareAcceleration();

let win = null;

const actions = {
  async open({ url, width = 1280, height = 800 }) {
    win?.destroy();
    const errors = [];
    win = new BrowserWindow({
      show: false,
      width,
      height,
      useContentSize: true,
      webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
    });
    win.errors = errors;
    win.webContents.on('render-process-gone', () => app.exit(1));
    win.webContents.on('console-message', (event) => event.level === 'error' && errors.push(event.message));
    await win.loadURL(url);
  },
  evaluate: ({ code }) => win.webContents.executeJavaScript(code, true),
  errors: () => win.errors,
};

app.whenReady().then(() => {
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
