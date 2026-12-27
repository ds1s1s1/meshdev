import fs from 'node:fs';
import path from 'node:path';
import type { AgentSpec, PermissionAsk } from './types.js';

/** What a CLI wants to do, in the same shape for both CLIs. */
export interface ToolRequest {
  kind: 'room' | 'read' | 'old-bridge' | PermissionAsk['kind'];
  /** The command, the file path, or a short name of the action. */
  title: string;
  /** Plain description of the action, e.g. "Edit src/app.js". */
  label: string;
  /** Files an edit touches, as the CLI wrote them. */
  paths: string[];
  input: Record<string, unknown>;
}

export type Verdict = { allow: true } | { allow: false; reason: string; byUser?: boolean };

export interface Judgement {
  action: 'allow' | 'ask' | 'refuse';
  reason: string;
  /** Files to reserve before the edit, relative to the project with forward slashes. */
  files: string[];
}

// Changing these can run code later or loosen the rules, so being inside the project is not enough.
const SENSITIVE = new Set(['.git', '.claude', '.gemini', '.agents', '.vscode']);

/** Follows links as far as the path exists. Null when a link leads nowhere, because its target is unknown. */
function realPath(target: string): string | null {
  try {
    return fs.realpathSync.native(target);
  } catch {
    if (fs.lstatSync(target, { throwIfNoEntry: false })) return null;
    const parent = path.dirname(target);
    if (parent === target) return target;
    const realParent = realPath(parent);
    return realParent === null ? null : path.join(realParent, path.basename(target));
  }
}

/** Path inside the project with forward slashes, or null when it is outside. */
export function projectPath(projectDir: string, file: string): string | null {
  let root: string | null;
  let target: string | null;
  try {
    root = realPath(path.resolve(projectDir));
    target = realPath(path.resolve(projectDir, file));
  } catch {
    return null; // Not a path this system can have.
  }
  if (root === null || target === null) return null;
  // On Windows path.relative ignores case, like the file system does.
  const relative = path.relative(root, target);
  if (!relative || path.isAbsolute(relative) || relative.split(path.sep)[0] === '..') return null;
  // "file.txt:name" is a hidden second stream of the file on Windows.
  if (process.platform === 'win32' && relative.includes(':')) return null;
  return relative.split(path.sep).join('/');
}

export function judge(request: ToolRequest, access: AgentSpec['access'], projectDir: string): Judgement {
  const { kind, paths } = request;
  if (kind === 'room' || kind === 'read') return { action: 'allow', reason: '', files: [] };
  if (kind === 'old-bridge') {
    return { action: 'refuse', reason: 'That is an old MeshDev connection. Use the tools of the server named "meshdev".', files: [] };
  }
  if (access === 'read' && kind !== 'other') {
    return { action: 'refuse', reason: 'You may only read in this room. Describe the change and let a teammate do it.', files: [] };
  }
  if (kind !== 'edit') return { action: access === 'full' ? 'allow' : 'ask', reason: '', files: [] };

  const inside = paths.map((file) => projectPath(projectDir, file));
  const files = inside.filter((file) => file !== null);
  const ordinary =
    paths.length > 0 &&
    files.length === paths.length &&
    !files.some((file) => file.split('/').some((part) => SENSITIVE.has(part.toLowerCase())));
  return { action: ordinary || access === 'full' ? 'allow' : 'ask', reason: '', files };
}

/** Path for people to read: short inside the project, whole outside it. */
export function shownPath(projectDir: string, file: string): string {
  return projectPath(projectDir, file) ?? file;
}

export function describeInput(input: Record<string, unknown>): string {
  return Object.entries(input)
    .map(([name, value]) => `${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join('\n');
}
