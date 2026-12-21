#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const guardScript = path.resolve(__dirname, 'git-pre-commit-guard.mjs').replace(/\\/g, '/');

const targetRepo = process.argv[2];
if (!targetRepo) {
  console.error('Usage: node scripts/install-git-guard.mjs <path-to-git-repo>');
  process.exit(1);
}

const hooksDir = path.resolve(targetRepo, '.git', 'hooks');
if (!fs.existsSync(hooksDir)) {
  console.error(`Git hooks directory not found: ${hooksDir}`);
  process.exit(1);
}

const hookPath = path.join(hooksDir, 'pre-commit');
const marker = '# meshdev-pre-commit-guard';
const escapedGuard = guardScript.replace(/(["\\$`])/g, '\\$1');
const snippet = `\n${marker}\nnode "${escapedGuard}" || exit $?\n`;

if (fs.existsSync(hookPath)) {
  const existing = fs.readFileSync(hookPath, 'utf8');
  if (existing.includes(marker)) {
    console.log(`MeshDev git guard is already installed in ${hookPath}`);
    process.exit(0);
  }
  fs.appendFileSync(hookPath, snippet, 'utf8');
} else {
  fs.writeFileSync(hookPath, `#!/bin/sh\n${snippet}`, { encoding: 'utf8', mode: 0o755 });
}

console.log(`Installed MeshDev pre-commit guard at ${hookPath}`);
