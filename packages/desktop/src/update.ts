import type { MeshApi } from './api.js';
import { say } from './messages.js';
import { compareVersions } from './tools.js';

const LATEST = 'https://api.github.com/repos/ds1s1s1/meshdev/releases/latest';

type Fetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Pick<Response, 'ok' | 'json'>>;

/** Only looks. Downloading is left to the user, because the app is not signed and cannot prove what it fetched. */
export async function newestRelease(current: string, get: Fetch): ReturnType<MeshApi['checkUpdate']> {
  let release: { tag_name?: unknown; html_url?: unknown };
  try {
    const res = await get(LATEST, { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error();
    release = (await res.json()) as typeof release;
  } catch {
    return { ok: false, message: say('ما قدرنا نوصل إلى GitHub. تأكد من الاتصال وجرّب.', 'GitHub could not be reached. Check your connection and try again.') };
  }
  const version = String(release.tag_name ?? '').replace(/^v/, '');
  const url = String(release.html_url ?? '');
  if (compareVersions(version, current) <= 0 || !url.startsWith('https://github.com/ds1s1s1/meshdev/')) {
    return { ok: true, message: say('عندك آخر إصدار.', 'You have the latest version.') };
  }
  return { ok: true, message: say(`نزل الإصدار ${version}.`, `Version ${version} is out.`), url };
}
