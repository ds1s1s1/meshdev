import type { Prefs } from './api.js';

let lang: Prefs['lang'] = 'ar';

export function setLang(next: Prefs['lang']): void {
  lang = next;
}

/** Picks the sentence in the user's language. */
export function say(ar: string, en: string): string {
  return lang === 'ar' ? ar : en;
}

/** An error whose message is already written for the user. Anything else is a bug and is logged. */
export class UserError extends Error {}
