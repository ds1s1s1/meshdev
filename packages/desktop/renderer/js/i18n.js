import { STRINGS } from './strings.js';

let lang = 'ar';
let plural = new Intl.PluralRules('ar');
let clock;
let day;

export const getLang = () => lang;

export function setLang(next) {
  lang = next === 'en' ? 'en' : 'ar';
  const locale = lang === 'ar' ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB';
  plural = new Intl.PluralRules(lang);
  clock = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', hour12: true });
  day = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long' });
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
}

function template(key, vars) {
  const entry = STRINGS[key]?.[lang];
  if (entry === undefined) throw new Error(`Missing text: ${key}`);
  if (typeof entry === 'string') return entry;
  return entry[plural.select(vars.n)] ?? entry.other;
}

// Isolation marks keep a file name or an English name from reordering the Arabic sentence around it.
// A list of numbers has no letters to give it a direction, so it follows the sentence.
const isolate = (value) => (/\p{L}/u.test(value) ? `\u2068${value}\u2069` : String(value));

export function t(key, vars = {}) {
  return template(key, vars).replace(/\{(\w+)\}/g, (_, name) => isolate(vars[name] ?? ''));
}

/** Like `t`, for sentences that hold elements. Returns an array of strings and nodes. */
export function tNodes(key, vars) {
  return template(key, vars)
    .split(/(\{\w+\})/)
    .map((part) => (/^\{\w+\}$/.test(part) ? vars[part.slice(1, -1)] : part));
}

export const formatTime = (iso) => clock.format(new Date(iso));

export function formatDay(iso) {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days <= 0) return t('time.today');
  if (days === 1) return t('time.yesterday');
  return day.format(new Date(iso));
}

export function formatAgo(iso) {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso)) / 60_000));
  if (minutes < 1) return t('time.now');
  if (minutes < 60) return t('time.minutes', { n: minutes });
  if (minutes < 24 * 60) return t('time.hours', { n: Math.round(minutes / 60) });
  return formatDay(iso);
}
