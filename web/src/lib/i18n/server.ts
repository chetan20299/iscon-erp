// Server half of i18n. Locale: the signed-in user's setting, then the `lang` cookie (login page), then English.
import { cookies } from 'next/headers';
import { cache } from 'react';
import { getSession } from '../session';
import { en } from './en';
import { gu } from './gu';
import { hi } from './hi';
import { LANG_COOKIE, isLocale, makeT, type Dict, type Key, type Locale, type T } from '.';

export const DICTS: Record<Locale, Dict> = { en, hi, gu };

/** Cached per request. */
export const getLocale = cache(async (): Promise<Locale> => {
  const s = await getSession();
  if (s && isLocale(s.user.language)) return s.user.language;
  const c = (await cookies()).get(LANG_COOKIE)?.value;
  return isLocale(c) ? c : 'en';
});

/** `const t = await getT(); t('common.save')`. Cached per request. */
export const getT = cache(async (): Promise<T> => {
  const l = await getLocale();
  return makeT(l, DICTS[l]);
});

// ---------- English messages from server actions ----------
// Zod schemas and older actions produce English text. runAction() passes every message through translateMessage:
// an exact English value becomes its key's translation; err.*/ok.* templates ("{label} is required.") are matched
// with their parts translated too. ponytail: linear scan over templates, only runs for action results (a few per submit).
const exact = new Map<string, Key>();
const templates: [RegExp, Key, string[]][] = [];
for (const [k, v] of Object.entries(en) as [Key, string][]) {
  if (!v.includes('{')) { if (!exact.has(v)) exact.set(v, k); continue; }
  if (!/^(err|ok)\./.test(k)) continue;
  const names: string[] = [];
  const re = v.split(/\{(\w+)\}/).map((p, i) => (i % 2 ? (names.push(p), '(.+?)') : p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('');
  templates.push([new RegExp(`^${re}$`, 's'), k, names]);
}

export function translateMessage(t: T, msg: string): string {
  if (t.locale === 'en') return msg;
  const k = exact.get(msg);
  if (k) return t(k);
  for (const [re, key, names] of templates) {
    const m = re.exec(msg);
    if (m) return t(key, Object.fromEntries(names.map((n, i) => [n, exact.has(m[i + 1]) ? t(exact.get(m[i + 1])!) : m[i + 1]])));
  }
  return msg;
}
