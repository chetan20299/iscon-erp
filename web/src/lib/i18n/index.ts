// Translation core, safe on server and client. Dictionaries: ./en.ts (source of truth), ./hi.ts, ./gu.ts.
// Server components: `const t = await getT()` (./server). Client components: `const t = useT()` (./client).
// Shared sync components that render in both (ui.tsx, list.tsx): `<T k="…" />`.
import type { en } from './en';

export type Key = keyof typeof en;
export type Dict = Record<Key, string>;
export const LOCALES = ['en', 'hi', 'gu'] as const;
export type Locale = (typeof LOCALES)[number];
export const LOCALE_NAMES: Record<Locale, string> = { en: 'English', hi: 'हिन्दी', gu: 'ગુજરાતી' };
export const LANG_COOKIE = 'lang';
export const isLocale = (v: unknown): v is Locale => LOCALES.includes(v as Locale);

export type Vars = Record<string, string | number | null | undefined>;
/** "{name} saved" + { name: 'Rice' }. Numbers get en-IN digits (12,34,567) in every language. */
export const fill = (s: string, vars?: Vars) =>
  vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (vars[k] == null ? m : typeof vars[k] === 'number' ? vars[k].toLocaleString('en-IN') : String(vars[k]))) : s;

export type T = {
  (key: Key, vars?: Vars): string;
  locale: Locale;
  /** Computed keys (status codes, nav hrefs): the fallback shows when the key is not in the dictionary. */
  dyn: (key: string, fallback: string, vars?: Vars) => string;
};

export function makeT(locale: Locale, dict: Partial<Dict>): T {
  const t = ((key: Key, vars?: Vars) => fill(dict[key] ?? key, vars)) as T;
  t.locale = locale;
  t.dyn = (key, fallback, vars) => fill((dict as Record<string, string>)[key] ?? fallback, vars);
  return t;
}

/** Intl locale for dates: month and weekday names in the user's language, Latin digits. */
export const dateLocale = (l: Locale) => (l === 'en' ? 'en-IN' : `${l}-IN-u-nu-latn`);
