#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const templateDir = path.join(rootDir, 'packages', 'bridge-antigravity', 'plugin-template');
const bridgeDist = path.join(rootDir, 'packages', 'bridge-antigravity', 'dist', 'index.js').replace(/\\/g, '/');
const targetDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'meshdev');

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      let content = fs.readFileSync(srcPath, 'utf8');
      content = content.replace(/__MESHDEV_AGY_BRIDGE_DIST__/g, bridgeDist);
      fs.writeFileSync(destPath, content, 'utf8');
    }
  }
}

copyDir(templateDir, targetDir);
console.log(`Installed MeshDev Antigravity plugin to: ${targetDir}`);
console.log(`Remember to set MESHDEV_HUB_URL, MESHDEV_ROOM, and MESHDEV_TOKEN inside:\n  ${path.join(targetDir, 'mcp_config.json')}`);
