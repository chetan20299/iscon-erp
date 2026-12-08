'use client';
// Client half of i18n: the root layout passes the current locale's dictionary once; useT() reads it.
import { createContext, use, useMemo, type ReactNode } from 'react';
import { makeT, type Dict, type Key, type Locale, type T as TFn, type Vars } from '.';

const Ctx = createContext<TFn>(makeT('en', {}));

export function I18nProvider({ locale, dict, children }: { locale: Locale; dict: Dict; children: ReactNode }) {
  const t = useMemo(() => makeT(locale, dict), [locale, dict]);
  return <Ctx value={t}>{children}</Ctx>;
}

export const useT = () => use(Ctx);

/** Translated text for shared components that render in both server and client trees. */
export function T({ k, v }: { k: Key; v?: Vars }) {
  return useT()(k, v);
}
