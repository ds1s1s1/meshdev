import type { Runtime } from './api.js';

const RUNTIME_NAME: Record<Runtime, string> = { 'claude-code': 'Claude', antigravity: 'Antigravity' };
const RUNTIME_ID: Record<Runtime, string> = { 'claude-code': 'claude', antigravity: 'agy' };

/** Agents write each other's ids, so an Arabic name becomes readable Latin letters, not a number. */
const LATIN: Record<string, string> = {
  ا: 'a', أ: 'a', إ: 'i', آ: 'aa', ٱ: 'a', ب: 'b', ت: 't', ث: 'th', ج: 'j', ح: 'h', خ: 'kh', د: 'd', ذ: 'th', ر: 'r',
  ز: 'z', س: 's', ش: 'sh', ص: 's', ض: 'd', ط: 't', ظ: 'z', ع: 'aa', غ: 'gh', ف: 'f', ق: 'q', ك: 'k', ل: 'l', م: 'm',
  ن: 'n', ه: 'h', ة: 'a', و: 'w', ؤ: 'w', ي: 'y', ى: 'a', ئ: 'y', ء: '',
};

function firstFree(base: string, taken: Iterable<string>, join: string): string {
  const used = new Set([...taken].map((t) => t.toLowerCase()));
  let candidate = base;
  for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${base}${join}${n}`;
  return candidate;
}

export function agentIdFor(owner: string, runtime: Runtime, taken: Iterable<string>): string {
  const slug = [...owner.normalize('NFC')]
    .map((ch) => LATIN[ch] ?? ch)
    .join('')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f\u064b-\u0652\u0640]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
    .replace(/-$/, '');
  return firstFree(slug ? `${RUNTIME_ID[runtime]}-${slug}` : RUNTIME_ID[runtime], taken, '-');
}

export function agentNameFor(owner: string, runtime: Runtime, taken: Iterable<string>): string {
  const used = [...taken];
  const plain = RUNTIME_NAME[runtime];
  if (!used.some((name) => name.toLowerCase() === plain.toLowerCase())) return plain;
  return firstFree(owner ? `${plain} (${owner.slice(0, 40)})` : plain, used, ' ');
}
