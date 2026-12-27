import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');
const packagesRoot = path.resolve(desktopRoot, '..');

const distDir = path.join(desktopRoot, 'dist');
const bridgesDir = path.join(desktopRoot, 'resources', 'bridges');

fs.rmSync(distDir, { recursive: true, force: true });
fs.rmSync(bridgesDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });
fs.mkdirSync(bridgesDir, { recursive: true });

// 1. Electron Main Process (CJS, zero sourcemaps)
await esbuild.build({
  entryPoints: [path.join(desktopRoot, 'src/main.ts')],
  outfile: path.join(distDir, 'main.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  sourcemap: false,
  minify: false,
  external: ['electron', 'node:sqlite', 'bufferutil', 'utf-8-validate'],
  // The hub uses import.meta only to find its web page, and the app passes that folder itself.
  logOverride: { 'empty-import-meta': 'silent' },
});

// 2. Electron Preload Script (CJS, sandbox-safe, zero sourcemaps)
await esbuild.build({
  entryPoints: [path.join(desktopRoot, 'src/preload.ts')],
  outfile: path.join(distDir, 'preload.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  sourcemap: false,
  minify: false,
  external: ['electron'],
});

// 3. Standalone self-contained bridges (ESM, zero node_modules needed on friend's PC!)
const esmBanner = {
  js: "import { createRequire as __meshCreateRequire } from 'node:module'; const require = __meshCreateRequire(import.meta.url);",
};

await esbuild.build({
  entryPoints: [path.join(packagesRoot, 'bridge-claude/src/index.ts')],
  outfile: path.join(bridgesDir, 'claude-channel.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: false,
  minify: false,
  banner: esmBanner,
  external: ['bufferutil', 'utf-8-validate'],
});

await esbuild.build({
  entryPoints: [path.join(packagesRoot, 'bridge-antigravity/src/index.ts')],
  outfile: path.join(bridgesDir, 'antigravity-bridge.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: false,
  minify: false,
  banner: esmBanner,
  external: ['bufferutil', 'utf-8-validate'],
});

// Skill and plugin files that connectEditor copies
fs.copyFileSync(
  path.join(packagesRoot, 'bridge-claude/skills/meshdev-collab/SKILL.md'),
  path.join(bridgesDir, 'claude-skill.md')
);
fs.cpSync(
  path.join(packagesRoot, 'bridge-antigravity/plugin-template'),
  path.join(bridgesDir, 'antigravity-plugin-template'),
  { recursive: true }
);

console.log('Bundled the main process, the preload script and the editor bridges.');
