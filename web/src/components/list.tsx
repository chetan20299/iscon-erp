// Responsive list: a table from 768px, readable cards on phones. Server component.
//
// INFINITE SCROLL (use it on every list that can grow past ~20 rows):
//   1. Query LIMIT ${LIST_SIZE + 1} with a stable ORDER BY ending in id, keep `count(*) OVER () AS total_count`, and
//      continue after the cursor: AND (${afterOf(sp)}::uuid IS NULL OR (x.created_at, x.id) < (SELECT created_at, id FROM t WHERE id = ${afterOf(sp)}))
//      (`afterOf`, `LIST_SIZE` from '@/lib/paging'). Put that query, and the columns/href/mobileRow ("view"), in module-level functions.
//   2. Add a module-level server action that re-checks access and renders the next page with the same filters:
//        async function more(sp: SP, after: string) { 'use server'; const ctx = await requireTenant(...); // same permission checks
//          return morePage(await rowsFor(ctx, { ...sp, after }), view(ctx)); }
//   3. <ResponsiveList rows={rows} {...view(ctx)} empty="…" more={{ noun: 'orders', load: more.bind(null, sp) }} />
// The first page stays server-rendered; later pages append to both the phone list and the table, deduped by id.
// The footer reads "Showing 40 of 134 orders" (total from total_count), with Load more / Retry, then "All 134 orders shown".
// Example: src/app/(tenant)/orders/page.tsx.
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Icon, type IconName } from './icon';
import { countLabel, keyset, LIST_SIZE, pageList, totalOf } from '@/lib/paging';
import { T } from '@/lib/i18n/client';
import { RowHighlight } from './client';
import { InfiniteList, MoreRows, type MorePage } from './infinite';
import { Card, EmptyState, cx } from './ui';

// Tapped / last-opened row stays highlighted (data-selected is set by RowHighlight).
const ROW = 'transition-colors hover:bg-saffron-50/60 data-[selected]:bg-saffron-100/70 data-[selected]:shadow-[inset_4px_0_0_var(--color-saffron-500)]';
const CARD = 'rounded-2xl border border-line bg-white p-4 shadow-card group-data-[selected]:border-saffron-400 group-data-[selected]:bg-saffron-50 group-data-[selected]:ring-2 group-data-[selected]:ring-saffron-200';

export type Column<T> = {
  label: string;
  cell: (row: T) => ReactNode;
  /** Shown as the card title on phones. */
  primary?: boolean;
  /** Shown top-right on phone cards (e.g. a status badge). */
  badge?: boolean;
  align?: 'right';
  hideOnMobile?: boolean;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows come straight from SQL
export type ListRow = Record<string, any>;

/** How rows look: shared by the page and its load-more server action. */
export type ListView<T> = {
  columns: Column<T>[]; href?: (row: T) => string;
  /** Compact one-line phone row for long lists (replaces the default card). */
  mobileRow?: (row: T) => { title: ReactNode; sub?: ReactNode; value?: ReactNode; badge?: ReactNode };
};

/** Infinite scroll: `load` is a bound server action returning `morePage(...)`; `noun` is plural ("orders"). */
export type More = { noun: string; load: (after: string) => Promise<MorePage>; total?: number; cap?: number };

function renderers<T extends ListRow>({ columns, href, mobileRow }: ListView<T>) {
  const primary = columns.find((c) => c.primary) ?? columns[0];
  const badge = columns.find((c) => c.badge);
  const rest = columns.filter((c) => c !== primary && c !== badge && !c.hideOnMobile);
  const m = (r: T) => {
    if (mobileRow) {
      const x = mobileRow(r);
      const body = (
        <div className="flex items-center gap-3 px-4 py-3">
          {/* The title keeps at least 10rem; on a narrow phone the amount and badge drop below it instead of squeezing it. */}
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          <div className="min-w-[10rem] flex-1">
            <p className="font-semibold text-brand-800 [overflow-wrap:anywhere]">{x.title}</p>
            {x.sub && <p className="truncate text-sm text-muted">{x.sub}</p>}
          </div>
          <div className="ml-auto shrink-0 text-right">
            {x.value && <p className="font-semibold tabular-nums">{x.value}</p>}
            {x.badge}
          </div>
          </div>
          {href && <Icon name="chevron" className="h-5 w-5 shrink-0 text-stone-400" />}
        </div>
      );
      return <li key={String(r.id)} data-row={String(r.id)} className={ROW}>{href ? <Link href={href(r)} className="block active:bg-brand-50">{body}</Link> : body}</li>;
    }
    const body = (
      <>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-[10rem] flex-1 font-display font-bold text-brand-800 [overflow-wrap:anywhere]">{primary.cell(r)}</div>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {badge && badge.cell(r)}
            {href && <Icon name="chevron" className="h-5 w-5 text-stone-400" />}
          </div>
        </div>
        <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm">
          {rest.map((c) => (
            <div key={c.label} className="contents">
              <dt className="text-muted">{c.label}</dt>
              <dd className="min-w-0 [overflow-wrap:anywhere]">{c.cell(r)}</dd>
            </div>
          ))}
        </dl>
      </>
    );
    return (
      <li key={String(r.id)} data-row={String(r.id)} className="group">
        {href ? <Link href={href(r)} className={cx(CARD, 'block transition active:scale-[0.99]')}>{body}</Link>
          : <div className={CARD}>{body}</div>}
      </li>
    );
  };
  const d = (r: T) => (
    <tr key={String(r.id)} data-row={String(r.id)} data-href={href?.(r)} className={cx(ROW, href && 'cursor-pointer')}>
      {columns.map((c) => (
        <td key={c.label} className={cx('whitespace-nowrap px-4 py-3', c.align === 'right' && 'text-right tabular-nums')}>
          {c === primary && href ? <Link href={href(r)} className="font-semibold text-brand-700 underline decoration-brand-200 underline-offset-4 hover:decoration-saffron-500">{c.cell(r)}</Link> : c.cell(r)}
        </td>
      ))}
    </tr>
  );
  return { m, d };
}

/** For load-more server actions: rows fetched with LIMIT size + 1 → the next page for ResponsiveList. */
export function morePage<T extends ListRow>(rows: readonly T[], view: ListView<T>, size = LIST_SIZE): MorePage {
  const { rows: kept, next } = keyset(rows, size);
  const { m, d } = renderers(view);
  return { next, items: kept.map((r) => ({ id: String(r.id), m: m(r), d: d(r) })) };
}

export function ResponsiveList<T extends ListRow>({ rows: all, columns, href, empty, emptyIcon, emptyAction, mobileRow, more }: ListView<T> & {
  rows: readonly T[]; empty: ReactNode; emptyIcon?: IconName; emptyAction?: ReactNode;
  /** Infinite scroll; pass rows fetched with LIMIT LIST_SIZE + 1. See the note at the top of this file. */
  more?: More;
}) {
  if (!all.length) return <EmptyState title={<T k="ui.nothingHere" />} icon={emptyIcon} action={emptyAction}>{empty}</EmptyState>;
  const { rows, next } = more ? keyset(all) : { rows: [...all], next: null };
  const { m, d } = renderers({ columns, href, mobileRow });
  const list = (
    <>
      <RowHighlight as="ul" className={mobileRow ? 'animate-fade-up divide-y divide-line overflow-hidden rounded-2xl border border-line bg-white shadow-card md:hidden' : 'animate-fade-up space-y-3 md:hidden'}>
        {rows.map(m)}
        {more && <MoreRows kind="m" />}
      </RowHighlight>
      {/* Only this box scrolls sideways on narrow screens, never the page. */}
      <Card className="scroll-x hidden animate-fade-up p-0 sm:p-0 md:block">
        <table className="w-full min-w-max text-left">
          <thead className="border-b border-line bg-brand-50/60 text-sm text-brand-700">
            <tr>{columns.map((c) => <th key={c.label} className={cx('whitespace-nowrap px-4 py-3 font-semibold', c.align === 'right' && 'text-right')}>{c.label}</th>)}</tr>
          </thead>
          <RowHighlight as="tbody" className="divide-y divide-line">
            {rows.map(d)}
            {more && <MoreRows kind="d" />}
          </RowHighlight>
        </table>
      </Card>
    </>
  );
  if (!more) return list;
  const ids = rows.map((r) => String(r.id));
  const total = more.total ?? totalOf(all);
  return (
    <InfiniteList key={`${ids[0]}:${next}:${total}`} ids={ids} next={next} noun={more.noun} load={more.load} total={countLabel(total, more.cap)}>
      {list}
    </InfiniteList>
  );
}

/** GET search/filter bar; values live in the URL so results can be bookmarked and shared. */
export function FilterBar({ q, placeholder, selects = [], hidden = {} }: {
  q?: string; placeholder: string; hidden?: Record<string, string>;
  selects?: { name: string; label: string; value?: string; options: { value: string; label: string }[] }[];
}) {
  return (
    <form role="search" className="mb-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <div className="relative min-w-0 flex-1 sm:min-w-56">
        <Icon name="search" className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-stone-400" />
        <input name="q" defaultValue={q} placeholder={placeholder} aria-label={placeholder} type="search"
          className="min-h-12 w-full rounded-full border border-stone-300 bg-white pl-11 pr-4 shadow-card outline-none transition focus:border-brand-500 focus:ring-4 focus:ring-brand-500/15" />
      </div>
      <div className="grid min-w-0 grid-cols-2 gap-2 sm:flex sm:flex-wrap">
        {selects.map((s) => (
          <select key={s.name} name={s.name} defaultValue={s.value ?? ''} aria-label={s.label}
            className="min-h-12 min-w-0 rounded-full border border-stone-300 bg-white px-4 shadow-card outline-none only-of-type:col-span-2 focus:border-brand-500">
            {s.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        ))}
        <button className="col-span-full inline-flex min-h-12 items-center justify-center gap-2 rounded-full bg-brand-700 px-6 font-semibold text-white shadow-card transition hover:bg-brand-800 active:scale-[0.97]">
          <Icon name="search" className="h-5 w-5" /><T k="common.search" />
        </button>
      </div>
    </form>
  );
}

export function Tabs({ tabs, active }: { tabs: { href: string; label: string }[]; active: string }) {
  return (
    <nav aria-label="Sections" className="scroll-x -mx-4 mb-4 px-4">
      <ul className="flex gap-2">
        {tabs.map((t) => (
          <li key={t.href}>
            <Link href={t.href} aria-current={t.href === active ? 'page' : undefined}
              className={cx('inline-flex min-h-11 items-center whitespace-nowrap rounded-full px-4 font-semibold transition active:scale-95',
                t.href === active ? 'bg-brand-700 text-white shadow-card' : 'border border-line bg-white text-brand-800 hover:border-brand-300')}>
              {t.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/**
 * Page links under a list. `params` are the page's current search params (kept on every link).
 * Phones get Prev · "Page 2 of 6" · Next; wider screens also get numbered pages.
 */
export function Pagination({ path, params, page, size, total, shown }: {
  path: string; params: Record<string, string | undefined>; page: number; size: number; total: number; shown: number;
}) {
  const pages = Math.max(1, Math.ceil(total / size));
  const link = (p: number) => {
    const u = new URLSearchParams(Object.entries({ ...params, page: p > 1 ? String(p) : undefined }).filter(([, v]) => v) as [string, string][]);
    const s = u.toString();
    return `${path}${s ? `?${s}` : ''}`;
  };
  // Asked for a page past the end (e.g. after a filter shrank the list).
  if (!shown && page > 1) {
    return <p className="mt-4 text-center"><Link href={link(1)} className="font-semibold text-brand-700 underline"><T k="ui.backToFirst" /></Link></p>;
  }
  if (pages <= 1) return total > 0 ? <p className="mt-3 text-sm text-muted">{total === 1 ? <T k="ui.entriesOne" /> : <T k="ui.entries" v={{ count: total }} />}</p> : null;
  const from = (page - 1) * size + 1;
  const btn = 'inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-full px-3 text-sm font-semibold transition active:scale-95';
  const off = 'pointer-events-none opacity-40';
  return (
    <nav aria-label="Pages" className="mt-4 flex flex-col items-center gap-2 sm:flex-row sm:justify-between">
      <p className="text-sm text-muted"><T k="ui.showingRange" v={{ from, to: from + shown - 1, total }} /></p>
      <div className="flex items-center gap-1 rounded-full border border-line bg-white p-1 shadow-card">
        <Link href={link(page - 1)} aria-disabled={page <= 1} tabIndex={page <= 1 ? -1 : undefined} className={cx(btn, 'text-brand-800 hover:bg-brand-50', page <= 1 && off)}>
          <Icon name="back" className="h-4 w-4" /><T k="ui.prev" /></Link>
        <span className="px-2 text-sm font-semibold text-brand-800 sm:hidden"><T k="ui.pageOf" v={{ page, pages }} /></span>
        <span className="hidden items-center gap-1 sm:flex">
          {pageList(page, pages).map((p, i) => p === null
            ? <span key={`gap${i}`} className="px-1 text-muted">…</span>
            : <Link key={p} href={link(p)} aria-current={p === page ? 'page' : undefined}
                className={cx(btn, p === page ? 'bg-saffron-500 text-brand-900' : 'text-brand-800 hover:bg-brand-50')}>{p}</Link>)}
        </span>
        <Link href={link(page + 1)} aria-disabled={page >= pages} tabIndex={page >= pages ? -1 : undefined} className={cx(btn, 'text-brand-800 hover:bg-brand-50', page >= pages && off)}>
          <T k="ui.next" /><Icon name="chevron" className="h-4 w-4" /></Link>
      </div>
    </nav>
  );
}
