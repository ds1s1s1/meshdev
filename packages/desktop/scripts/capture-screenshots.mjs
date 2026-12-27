/**
 * Takes pictures of the interface against a real hub with a made-up project.
 *
 *   node scripts/capture-screenshots.mjs                         the README pictures, into docs/screenshots
 *   node scripts/capture-screenshots.mjs <folder> room:ar:light:small ...   chosen scenes, into a folder
 *   node scripts/capture-screenshots.mjs --check [folder] [part of a name]   tries the main actions, prints what fails and saves a picture of it
 *   node scripts/capture-screenshots.mjs --demo [folder]         the moving pictures, into docs/screenshots (needs ffmpeg)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startHubServer } from '../../hub/dist/server.js';
import { seed } from './capture-seed.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const electron = createRequire(import.meta.url)('electron');
const [first, ...only] = process.argv.slice(2);
const mode = first === '--check' ? 'check' : first === '--demo' ? 'demo' : first ? 'all' : 'readme';
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'meshdev-capture-'));
const pictures = path.resolve(here, '../../../docs/screenshots');
const outDir = { all: () => path.resolve(first), check: () => path.resolve(only[0] ?? temp), demo: () => path.resolve(only[0] ?? path.join(temp, 'frames')), readme: () => pictures }[mode]();

fs.mkdirSync(outDir, { recursive: true });
const dbPath = path.join(temp, 'hub.sqlite');
const LONG = mode === 'check' ? 5000 : 0;
let hub = await startHubServer({ port: 0, host: '127.0.0.1', dbPath });
try {
  const file = path.join(temp, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ mode, only, outDir, langs: { en: seed(hub, 'en', LONG), ar: seed(hub, 'ar') } }));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, [path.join(here, 'capture-electron.cjs'), `--user-data-dir=${path.join(temp, 'profile')}`, file], { stdio: ['inherit', 'inherit', 'inherit', 'ipc'], env });
  // The checks turn the hub off and on again to see what the interface does without it.
  child.on('message', async (wanted) => {
    if (wanted === 'hub-off') await hub.close();
    else hub = await startHubServer({ port: hub.port, host: '127.0.0.1', dbPath });
    child.send(wanted);
  });
  process.exitCode = await new Promise((resolve, reject) => child.on('error', reject).on('exit', resolve));
  if (mode === 'demo' && !process.exitCode) {
    for (const [lang, end] of [['en', ''], ['ar', '-ar']]) {
      const filter = 'split[a][b];[a]palettegen=max_colors=256[p];[b][p]paletteuse=dither=none:diff_mode=rectangle';
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-framerate', '12', '-i', path.join(outDir, lang, '%04d.jpg'), '-vf', filter, path.join(pictures, `demo${end}.gif`)], { stdio: 'inherit' });
    }
  }
} finally {
  await hub.close();
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
