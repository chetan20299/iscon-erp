'use client';
// Client half of ResponsiveList's infinite scroll (see the usage note at the top of list.tsx).
// Holds the rows loaded after the server-rendered first page, loads the next page when the row at ~80% of the list
// (or the footer) scrolls into view, and shows "Showing 40 of 134 orders" / spinner / Load more / Retry / "All … shown".
import { usePathname, useSearchParams } from 'next/navigation';
import { createContext, Fragment, use, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useT } from '@/lib/i18n/client';
import { useOnline } from './client';
import { Icon } from './icon';
import { Spinner, buttonClass } from './ui';

export type MoreItem = { id: string; m: ReactNode; d: ReactNode };
export type MorePage = { items: MoreItem[]; next: string | null };

const Loaded = createContext<MoreItem[]>([]);

/** Rows loaded so far, rendered inside the phone list (`m`) or the table body (`d`). */
export function MoreRows({ kind }: { kind: 'm' | 'd' }) {
  return use(Loaded).map((i) => <Fragment key={i.id}>{i[kind]}</Fragment>);
}

export function InfiniteList({ children, ids, total, noun, next, load }: {
  children: ReactNode; ids: string[]; total: string; noun: string; next: string | null;
  load: (after: string) => Promise<MorePage>;
}) {
  const t = useT();
  const [items, setItems] = useState<MoreItem[]>([]);
  const [cursor, setCursor] = useState(next);
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');
  const busy = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const online = useOnline();
  const path = usePathname();
  const params = useSearchParams();

  const more = useCallback(async () => {
    if (!cursor || busy.current) return;
    busy.current = true;
    setState('loading');
    try {
      const page = await load(cursor);
      setItems((prev) => {
        const seen = new Set([...ids, ...prev.map((i) => i.id)]);
        return [...prev, ...page.items.filter((i) => !seen.has(i.id) && !!seen.add(i.id))];
      });
      setCursor(page.next);
      setState('idle');
    } catch {
      setState('error'); // offline, server error or timeout: the user retries
    } finally {
      busy.current = false;
    }
  }, [cursor, ids, load]);

  // Watch the row at ~80% of the visible list (phone list or table, whichever is shown) and the footer.
  useEffect(() => {
    if (!cursor || state !== 'idle' || !online || !root.current) return;
    const rows = [...root.current.querySelectorAll<HTMLElement>('[data-row]')].filter((e) => e.offsetParent !== null);
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) void more(); }, { rootMargin: '200px 0px' });
    const at = rows[Math.floor(rows.length * 0.8)];
    if (at) io.observe(at);
    if (foot.current) io.observe(foot.current);
    return () => io.disconnect();
  }, [items, cursor, state, online, more]);

  const shown = (ids.length + items.length).toLocaleString('en-IN');
  const qs = new URLSearchParams(params.toString());
  if (cursor) qs.set('after', cursor);
  return (
    <div ref={root}>
      <Loaded value={items}>{children}</Loaded>
      <div ref={foot} aria-live="polite" className="mt-4 flex flex-col items-center gap-2 text-center text-sm text-muted sm:flex-row sm:justify-between sm:text-left">
        {!cursor ? <p>{t('ui.allShown', { count: shown, noun })}</p> : (
          <>
            <p>{t('ui.showingOf', { shown, total, noun })}</p>
            {state === 'loading' ? <p className="inline-flex items-center gap-2 font-semibold text-brand-700"><Spinner className="h-5 w-5" />{t('ui.loadingMore')}</p>
              : state === 'error' || !online ? (
                <p role="alert" className="inline-flex flex-wrap items-center justify-center gap-2 text-red-700">
                  <Icon name={online ? 'alert' : 'wifiOff'} className="h-5 w-5 shrink-0" />
                  {online ? t('ui.couldNotLoadMore') : t('ui.youAreOffline')}
                  <button type="button" onClick={() => void more()} disabled={!online} className={buttonClass('secondary')}><Icon name="refresh" className="h-5 w-5" />{t('ui.retry')}</button>
                </p>
              ) : (
                // A real link, so it also works without JavaScript (the page reads ?after=); with JavaScript it appends in place.
                <a href={`${path}?${qs}`} onClick={(e) => { e.preventDefault(); void more(); }} className={buttonClass('secondary')}>{t('ui.loadMore')}</a>
              )}
          </>
        )}
      </div>
    </div>
  );
}
