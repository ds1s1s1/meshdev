import fs from 'node:fs';
import path from 'node:path';
import type { MeshApi } from './api.js';
import { say, UserError } from './messages.js';

const MAX_BYTES = 30 * 1024 * 1024;
const FOLDER = '.meshdev/attachments';

/** Files of the project are used where they are. Anything else is copied in, because agents may only read the project. */
export async function attachFile(projectDir: string, file: Parameters<MeshApi['attachFile']>[0]): Promise<string> {
  if (file.path) {
    const inside = path.relative(projectDir, file.path);
    if (inside && !inside.startsWith('..') && !path.isAbsolute(inside)) return inside.replaceAll('\\', '/');
  }
  const stat = file.path ? await fs.promises.stat(file.path) : null;
  if (stat && !stat.isFile()) throw new UserError(say('أرفق ملفات، مو مجلدات.', 'Attach files, not folders.'));
  if ((stat?.size ?? file.data?.byteLength ?? 0) > MAX_BYTES) throw new UserError(say('الملف أكبر من 30 ميقا.', 'The file is larger than 30 MB.'));

  const root = path.join(projectDir, '.meshdev');
  const target = path.join(projectDir, FOLDER);
  await fs.promises.mkdir(target, { recursive: true });
  // Keeps the copies out of the user's commits without touching their own .gitignore.
  await fs.promises.writeFile(path.join(root, '.gitignore'), '*\n', { flag: 'wx' }).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'EEXIST') throw err;
  });
  const clean = path.basename(file.name).replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[.-]+/, '').slice(-80) || 'file';
  const name = `${Date.now()}-${clean}`;
  if (file.path) await fs.promises.copyFile(file.path, path.join(target, name));
  else await fs.promises.writeFile(path.join(target, name), file.data ?? new Uint8Array());
  return `${FOLDER}/${name}`;
}
