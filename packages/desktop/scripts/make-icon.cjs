/** Draws renderer/emblem.svg, the one source of the logo, into the icons Windows and the README need. Run with `npm run icon`. */
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const root = path.resolve(__dirname, '..');
const svg = fs.readFileSync(path.join(root, 'renderer/emblem.svg'), 'utf8');
const SIZES = [256, 128, 64, 48, 40, 32, 24, 20, 16];

const draw = (size) => `(async () => {
  const img = new Image();
  img.src = 'data:image/svg+xml;utf8,' + encodeURIComponent(${JSON.stringify(svg)}.replace('<svg ', '<svg width="${size}" height="${size}" '));
  await img.decode();
  const canvas = Object.assign(document.createElement('canvas'), { width: ${size}, height: ${size} });
  canvas.getContext('2d').drawImage(img, 0, 0, ${size}, ${size});
  return canvas.toDataURL('image/png').split(',')[1];
})()`;

function ico(frames) {
  const head = Buffer.alloc(6 + frames.length * 16);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(frames.length, 4);
  let offset = head.length;
  frames.forEach(({ size, png }, i) => {
    const at = 6 + i * 16;
    head[at] = head[at + 1] = size % 256;
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(png.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...frames.map((f) => f.png)]);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, skipTaskbar: true, focusable: false, webPreferences: { offscreen: true } });
  await win.loadURL('about:blank');
  const render = async (size) => Buffer.from(await win.webContents.executeJavaScript(draw(size)), 'base64');
  const frames = [];
  for (const size of SIZES) frames.push({ size, png: await render(size) });
  fs.mkdirSync(path.join(root, 'build'), { recursive: true });
  fs.writeFileSync(path.join(root, 'build/icon.png'), await render(512));
  fs.writeFileSync(path.join(root, 'build/icon.ico'), ico(frames));
  fs.writeFileSync(path.join(root, '../../docs/assets/meshdev-icon.png'), await render(512));
  app.quit();
}).catch((err) => {
  console.error(err);
  app.exit(1);
});
