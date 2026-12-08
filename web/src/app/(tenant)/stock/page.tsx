import type { Metadata } from 'next';
import Link from 'next/link';
import { Icon, type IconName } from '@/components/icon';
import { ResponsiveList, morePage, type ListRow, type ListView } from '@/components/list';
import { Badge, Card, EmptyState, LinkButton, PageHeader, StatTile, cx, fmtDate, inr, inr2 } from '@/components/ui';
import { LIST_SIZE, afterOf, cursorOf, encodeCursor } from '@/lib/paging';
import { withTenant, type Tx } from '@/lib/db';
import { inLocations, myLocations, type Location } from '@/lib/inventory';
import { can, type Permission } from '@/lib/permissions';
import { hasFeature } from '@/lib/plans';
import { lowStock } from '@/lib/reorder';
import { allowReadOnly, requireTenant, type TenantContext } from '@/lib/session';
import { fmtQty } from '@/lib/units';
import { getT } from '@/lib/i18n/server';
import type { Key, T } from '@/lib/i18n';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('nav:/stock') };
}

const ACTIONS: { href: string; label: Key; icon: IconName; perm: Permission[]; tone: string }[] = [
  { href: '/stock/in', label: 'purchasing.stk.in', icon: 'stockIn', perm: ['inventory.move'], tone: 'bg-emerald-600' },
  { href: '/stock/out?kind=wastage', label: 'purchasing.stk.wastage', icon: 'trash', perm: ['inventory.wastage', 'inventory.adjust'], tone: 'bg-red-600' },
  { href: '/stock/transfer', label: 'purchasing.stk.transfer', icon: 'transfer', perm: ['inventory.move'], tone: 'bg-sky-600' },
  { href: '/stock/count', label: 'purchasing.stk.count', icon: 'count', perm: ['inventory.count'], tone: 'bg-saffron-600' },
  { href: '/stock/out?kind=issue', label: 'purchasing.stk.used', icon: 'stockOut', perm: ['inventory.move'], tone: 'bg-brand-600' },
  { href: '/stock/adjust', label: 'purchasing.stk.adjust', icon: 'adjust', perm: ['inventory.adjust'], tone: 'bg-stone-600' },
];

type Tab = 'all' | 'low' | 'expiry';
type SP = Record<string, string | undefined>;
const tabOf = (sp: SP): Tab => (sp.tab === 'low' || sp.tab === 'expiry' ? sp.tab : 'all');
const ids = (locs: Location[], type: Location['type']) => locs.filter((l) => l.type === type).map((l) => l.id);

/** The user's places, and the ones picked with ?loc= (all of them when none or unknown). */
async function placesFor(tx: Tx, ctx: TenantContext, sp: SP) {
  const mine = await myLocations(tx, ctx);
  const selected: Location[] = sp.loc && sp.loc !== 'all' ? mine.filter((l) => l.key === sp.loc) : mine;
  return { mine, locs: selected.length ? selected : mine };
}

// Every list below is infinite (LIMIT LIST_SIZE + 1, keyset after the cursor).
// Many places at once: one row per item (total), so the list stays short on a phone. Cursor: product id.
function groupedRows(tx: Tx, locs: Location[], sp: SP) {
  const q = (sp.q ?? '').trim();
  const like = `%${q}%`;
  const after = afterOf(sp);
  return tx`
      SELECT count(*) OVER() AS total_count, b.product_id::text AS id, b.product_id, p.name, p.sku, u.code AS unit, sum(b.qty) AS qty, sum(b.qty * b.avg_cost) AS value,
             count(*) FILTER (WHERE b.qty > 0)::int AS places,
             bool_or((b.location_type = 'warehouse' AND p.reorder_level > 0 AND b.qty <= p.reorder_level)
                  OR (b.location_type = 'outlet' AND r.reorder_level > 0 AND b.qty <= r.reorder_level)) AS low
      FROM stock_balances b JOIN products p ON p.id = b.product_id JOIN units u ON u.id = p.stock_unit_id
      LEFT JOIN outlet_reorder_levels r ON b.location_type = 'outlet' AND r.outlet_id = b.location_id AND r.product_id = b.product_id
      WHERE ${inLocations(tx, locs)} AND (b.qty > 0 OR ${sp.zero === '1'})
        AND (${q}::text = '' OR p.name ILIKE ${like} OR p.sku ILIKE ${like})
        AND (${after}::uuid IS NULL OR (p.name, p.id) > (SELECT x.name, x.id FROM products x WHERE x.id = ${after}))
      GROUP BY b.product_id, p.name, p.sku, u.code ORDER BY p.name, b.product_id LIMIT ${LIST_SIZE + 1}`;
}

// One place: one row per item, so the product id is the cursor.
function placeRows(tx: Tx, locs: Location[], sp: SP) {
  const q = (sp.q ?? '').trim();
  const like = `%${q}%`;
  const after = afterOf(sp);
  return tx`
      SELECT count(*) OVER() AS total_count, b.product_id::text AS id, b.product_id, p.name, p.sku, u.code AS unit, b.location_type, b.location_id,
             coalesce(w.name, o.name) AS location, b.qty, b.avg_cost, b.qty * b.avg_cost AS value,
             CASE WHEN b.location_type = 'warehouse' THEN p.reorder_level ELSE coalesce(r.reorder_level, 0) END AS level
      FROM stock_balances b JOIN products p ON p.id = b.product_id JOIN units u ON u.id = p.stock_unit_id
      LEFT JOIN warehouses w ON w.id = b.warehouse_id LEFT JOIN outlets o ON o.id = b.outlet_id
      LEFT JOIN outlet_reorder_levels r ON b.location_type = 'outlet' AND r.outlet_id = b.location_id AND r.product_id = b.product_id
      WHERE ${inLocations(tx, locs)} AND (b.qty > 0 OR ${sp.zero === '1'})
        AND (${q}::text = '' OR p.name ILIKE ${like} OR p.sku ILIKE ${like})
        AND (${after}::uuid IS NULL OR (p.name, p.id) > (SELECT x.name, x.id FROM products x WHERE x.id = ${after}))
      ORDER BY p.name, p.id LIMIT ${LIST_SIZE + 1}`;
}

// Low stock (warehouses and outlets), most urgent first. Cursor: [stock ÷ level, product id, place id].
async function lowRows(tx: Tx, locs: Location[], sp: SP) {
  const q = (sp.q ?? '').trim();
  const like = `%${q}%`;
  const c = cursorOf(sp, ['num', 'uuid', 'uuid']);
  const rows = await tx`
      SELECT count(*) OVER() AS total_count, l.product_id, l.location_type, l.location_id, l.qty, l.reorder_level, l.reorder_qty, l.on_order,
             round(l.qty / l.reorder_level, 6)::text AS k, p.name, p.sku, u.code AS unit, coalesce(w.name, o.name) AS location
      FROM (${lowStock(tx, ids(locs, 'warehouse'), ids(locs, 'outlet'))}) l
      JOIN products p ON p.id = l.product_id JOIN units u ON u.id = p.stock_unit_id
      LEFT JOIN warehouses w ON l.location_type = 'warehouse' AND w.id = l.location_id
      LEFT JOIN outlets o ON l.location_type = 'outlet' AND o.id = l.location_id
      WHERE (${q}::text = '' OR p.name ILIKE ${like} OR p.sku ILIKE ${like})
        AND (${c === null} OR (round(l.qty / l.reorder_level, 6), p.name, p.id, l.location_id)
             > (${c?.[0] ?? null}::numeric, (SELECT x.name FROM products x WHERE x.id = ${c?.[1] ?? null}::uuid), ${c?.[1] ?? null}::uuid, ${c?.[2] ?? null}::uuid))
      ORDER BY round(l.qty / l.reorder_level, 6), p.name, p.id, l.location_id LIMIT ${LIST_SIZE + 1}`;
  return rows.map((r) => ({ ...r, id: encodeCursor([r.k, r.product_id, r.location_id]) }));
}

// Batches expiring within 30 days. Cursor: [batch id, place id]; expiry and name are looked up under RLS.
async function expiryRows(tx: Tx, locs: Location[], sp: SP) {
  const q = (sp.q ?? '').trim();
  const like = `%${q}%`;
  const c = cursorOf(sp, ['uuid', 'uuid']);
  const rows = await tx`
      SELECT count(*) OVER() AS total_count, sb.id AS batch_id, b.location_id, sb.product_id, p.name, p.sku, u.code AS unit, sb.batch_no, sb.expiry_date, b.qty,
             coalesce(w.name, o.name) AS location, sb.expiry_date - current_date AS days
      FROM stock_batch_balances b JOIN stock_batches sb ON sb.id = b.batch_id JOIN products p ON p.id = sb.product_id
      JOIN units u ON u.id = p.stock_unit_id
      LEFT JOIN warehouses w ON b.location_type = 'warehouse' AND w.id = b.location_id
      LEFT JOIN outlets o ON b.location_type = 'outlet' AND o.id = b.location_id
      WHERE b.qty > 0 AND sb.expiry_date IS NOT NULL AND sb.expiry_date <= current_date + 30 AND ${inLocations(tx, locs)}
        AND (${q}::text = '' OR p.name ILIKE ${like} OR sb.batch_no ILIKE ${like})
        AND (${c === null} OR (sb.expiry_date, p.name, sb.id, b.location_id)
             > (SELECT x.expiry_date, px.name, x.id, ${c?.[1] ?? null}::uuid FROM stock_batches x JOIN products px ON px.id = x.product_id WHERE x.id = ${c?.[0] ?? null}::uuid))
      ORDER BY sb.expiry_date, p.name, sb.id, b.location_id LIMIT ${LIST_SIZE + 1}`;
  return rows.map((r) => ({ ...r, id: encodeCursor([r.batch_id, r.location_id]) }));
}

const isLow = (r: ListRow) => Number(r.level) > 0 && Number(r.qty) <= Number(r.level);
const expiryBadge = (t: T, r: ListRow) => r.days < 0 ? <Badge tone="red">{t('purchasing.stk.expired')}</Badge> : r.days <= 7 ? <Badge tone="amber">{r.days === 0 ? t('purchasing.stk.today') : t('purchasing.daysN', { n: r.days })}</Badge> : <Badge tone="blue">{t('purchasing.daysN', { n: r.days })}</Badge>;
const OUT = (t: T) => <Badge tone="red">{t('purchasing.stk.out')}</Badge>;
const LOW = (t: T) => <Badge tone="amber">{t('purchasing.stk.low')}</Badge>;
const OK = (t: T) => <Badge tone="green">{t('purchasing.stk.ok')}</Badge>;
const stockHref = (r: ListRow) => `/products/${r.product_id}#stock`;

const views = (t: T): Record<'grouped' | Tab, ListView<ListRow>> => ({
  grouped: {
    href: stockHref,
    mobileRow: (r) => ({ title: r.name, sub: `${r.places === 1 ? t('purchasing.stk.placeOne') : t('purchasing.stk.placesN', { n: r.places })} · ${inr(r.value)}`, value: `${fmtQty(r.qty)} ${r.unit}`,
      badge: Number(r.qty) <= 0 ? OUT(t) : r.low ? LOW(t) : null }),
    columns: [
      { label: t('stock.col.item'), primary: true, cell: (r) => r.name },
      { label: 'SKU', hideOnMobile: true, cell: (r) => <span className="font-mono text-sm">{r.sku}</span> },
      { label: t('purchasing.stk.places'), align: 'right', cell: (r) => r.places },
      { label: t('purchasing.stk.totalQty'), align: 'right', cell: (r) => <strong className="font-semibold tabular-nums">{fmtQty(r.qty)} {r.unit}</strong> },
      { label: t('stock.col.value'), align: 'right', cell: (r) => inr(r.value) },
      { label: t('common.status'), badge: true, cell: (r) => Number(r.qty) <= 0 ? OUT(t) : r.low ? <Badge tone="amber">{t('purchasing.stk.lowAtPlace')}</Badge> : OK(t) },
    ],
  },
  all: {
    href: stockHref,
    mobileRow: (r) => ({ title: r.name, sub: `${r.location} · ${inr(r.value)}`, value: `${fmtQty(r.qty)} ${r.unit}`,
      badge: Number(r.qty) <= 0 ? OUT(t) : isLow(r) ? LOW(t) : null }),
    columns: [
      { label: t('stock.col.item'), primary: true, cell: (r) => r.name },
      { label: t('stock.col.location'), cell: (r) => <span className="inline-flex items-center gap-1.5"><Icon name={r.location_type === 'warehouse' ? 'warehouse' : 'store'} className="h-4 w-4 text-muted" />{r.location}</span> },
      { label: t('stock.form.quantity'), align: 'right', cell: (r) => <strong className="font-semibold tabular-nums">{fmtQty(r.qty)} {r.unit}</strong> },
      { label: t('purchasing.stk.avgCost'), align: 'right', hideOnMobile: true, cell: (r) => `${inr2(r.avg_cost)}/${r.unit}` },
      { label: t('stock.col.value'), align: 'right', cell: (r) => inr(r.value) },
      { label: t('common.status'), badge: true, cell: (r) => Number(r.qty) <= 0 ? OUT(t) : isLow(r) ? LOW(t) : OK(t) },
    ],
  },
  low: {
    href: stockHref,
    mobileRow: (r) => ({ title: r.name, sub: `${r.location} · ${t('purchasing.stk.reorderAtN', { qty: `${fmtQty(r.reorder_level)} ${r.unit}` })}${Number(r.on_order) > 0 ? ` · ${t('purchasing.stk.onOrderN', { qty: `${fmtQty(r.on_order)} ${r.unit}` })}` : ''}`, value: `${fmtQty(r.qty)} ${r.unit}`,
      badge: Number(r.qty) <= 0 ? OUT(t) : LOW(t) }),
    columns: [
      { label: t('stock.col.item'), primary: true, cell: (r) => r.name },
      { label: t('stock.col.place'), cell: (r) => <span className="inline-flex items-center gap-1.5"><Icon name={r.location_type === 'warehouse' ? 'warehouse' : 'store'} className="h-4 w-4 text-muted" />{r.location}</span> },
      { label: t('purchasing.stk.inStock'), align: 'right', cell: (r) => <strong className={Number(r.qty) <= 0 ? 'text-red-700' : 'text-saffron-700'}>{fmtQty(r.qty)} {r.unit}</strong> },
      { label: t('purchasing.stk.reorderAt'), align: 'right', cell: (r) => `${fmtQty(r.reorder_level)} ${r.unit}` },
      { label: t('purchasing.stk.suggestedOrder'), align: 'right', cell: (r) => r.reorder_qty ? `${fmtQty(r.reorder_qty)} ${r.unit}` : '—' },
      { label: t('purchasing.stk.onOrder'), align: 'right', cell: (r) => Number(r.on_order) > 0 ? `${fmtQty(r.on_order)} ${r.unit}` : '—' },
      { label: t('common.status'), badge: true, cell: (r) => Number(r.qty) <= 0 ? <Badge tone="red">{t('purchasing.stk.outOfStock')}</Badge> : LOW(t) },
    ],
  },
  expiry: {
    href: stockHref,
    mobileRow: (r) => ({ title: r.name, sub: `${r.batch_no} · ${r.location} · ${t('stock.entry.exp', { date: fmtDate(r.expiry_date, t.locale) })}`, value: `${fmtQty(r.qty)} ${r.unit}`, badge: expiryBadge(t, r) }),
    columns: [
      { label: t('stock.col.item'), primary: true, cell: (r) => r.name },
      { label: t('stock.col.batch'), cell: (r) => <span className="font-mono text-sm">{r.batch_no}</span> },
      { label: t('stock.col.location'), cell: (r) => r.location },
      { label: t('stock.form.quantity'), align: 'right', cell: (r) => `${fmtQty(r.qty)} ${r.unit}` },
      { label: t('stock.form.expiry'), cell: (r) => fmtDate(r.expiry_date, t.locale) },
      { label: t('common.status'), badge: true, cell: (r) => expiryBadge(t, r) },
    ],
  },
});

/** One page of the current tab's list, and how its rows look (shared by the page and `more`). */
async function listFor(tx: Tx, ctx: TenantContext, sp: SP, t: T) {
  const { mine, locs } = await placesFor(tx, ctx, sp);
  const tab = tabOf(sp);
  const grouped = tab === 'all' && locs.length > 1;
  const rows = grouped ? await groupedRows(tx, locs, sp) : tab === 'all' ? await placeRows(tx, locs, sp)
    : tab === 'low' ? await lowRows(tx, locs, sp) : await expiryRows(tx, locs, sp);
  return { mine, locs, grouped, rows, view: views(t)[grouped ? 'grouped' : tab] };
}

/** Infinite scroll for every tab: same places, tab, search and zero filter. */
async function more(sp: SP, after: string) {
  'use server';
  allowReadOnly();
  const ctx = await requireTenant('inventory.view');
  const { rows, view } = await withTenant(ctx, async (tx) => listFor(tx, ctx, { ...sp, after }, await getT()));
  return morePage(rows, view);
}

export default async function StockPage({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await requireTenant('inventory.view');
  const sp = { ...await searchParams };
  const tab = tabOf(sp);
  const q = (sp.q ?? '').trim();
  const p = ctx.permissions;
  const features = ctx.subscription?.features;
  const canRequest = can(p, 'purchase.request') && hasFeature(features, 'purchases');
  const canOrder = can(p, 'orders.place') && hasFeature(features, 'franchise_ordering');
  const t = await getT();

  const data = await withTenant(ctx, async (tx) => {
    const list = await listFor(tx, ctx, sp, t);
    const { locs } = list;
    const low = () => lowStock(tx, ids(locs, 'warehouse'), ids(locs, 'outlet')); // a fresh fragment per query
    const [sum] = await tx<{ value: string; items: number; low: number; expiring: number }[]>`
      SELECT coalesce((SELECT sum(b.qty * b.avg_cost) FROM stock_balances b WHERE ${inLocations(tx, locs)}), 0) AS value,
             (SELECT count(*)::int FROM stock_balances b WHERE b.qty > 0 AND ${inLocations(tx, locs)}) AS items,
             (SELECT count(*)::int FROM (${low()}) l) AS low,
             (SELECT count(*)::int FROM stock_batch_balances b JOIN stock_batches sb ON sb.id = b.batch_id
                WHERE b.qty > 0 AND sb.expiry_date <= current_date + 7 AND ${inLocations(tx, locs)}) AS expiring`;
    // Places below their reorder levels, for the "suggest" buttons on the low stock tab. Items already fully on order are left out.
    const short = tab === 'low' && (canRequest || canOrder) ? await tx<{ location_type: 'warehouse' | 'outlet'; location_id: string; name: string; items: number }[]>`
      SELECT l.location_type, l.location_id, coalesce(w.name, o.name) AS name, count(*)::int AS items
      FROM (${low()}) l LEFT JOIN warehouses w ON l.location_type = 'warehouse' AND w.id = l.location_id
      LEFT JOIN outlets o ON l.location_type = 'outlet' AND o.id = l.location_id
      WHERE greatest(l.reorder_level - l.qty, coalesce(l.reorder_qty, 0)) > l.on_order
      GROUP BY 1, 2, 3 ORDER BY 1 DESC, 3` : [];
    return { ...list, sum, short: short.filter((s) => (s.location_type === 'warehouse' ? canRequest : canOrder)) };
  });

  const actions = ACTIONS.filter((a) => a.perm.some((x) => can(p, x)));
  const base = (patch: Record<string, string | undefined>) => {
    const u = new URLSearchParams(Object.entries({ loc: sp.loc, tab, q: q || undefined, ...patch }).filter(([, v]) => v && v !== 'all') as [string, string][]);
    const s = u.toString();
    return `/stock${s ? `?${s}` : ''}`;
  };
  const activeLoc = sp.loc ?? 'all';

  if (!data.mine.length) {
    return (<><PageHeader title={t('nav:/stock')} icon="box" />
      <EmptyState icon="store" title={t('stock.noLocation')}>{t('stock.askAssignOutlet')}</EmptyState></>);
  }

  const empty = {
    all: q ? t('purchasing.stk.noMatch') : data.grouped ? t('purchasing.stk.noStock') : t('purchasing.stk.noStockHere'),
    low: t('purchasing.stk.noneLow'),
    expiry: t('purchasing.stk.noExpiry'),
  }[tab];

  return (
    <>
      <PageHeader title={t('nav:/stock')} icon="box" subtitle={activeLoc === 'all' ? (data.mine.length === 1 ? t('purchasing.stk.locOne') : t('purchasing.stk.locN', { n: data.mine.length })) : data.mine.find((l) => l.key === activeLoc)?.name}
        action={<Link href="/stock/movements" className="inline-flex min-h-12 items-center justify-center gap-2 rounded-full border border-line bg-white px-5 font-semibold text-brand-800 hover:bg-brand-50"><Icon name="ledger" className="h-5 w-5" />{t('purchasing.stk.history')}</Link>} />

      {actions.length > 0 && (
        <div className="mb-5 grid grid-cols-3 gap-2 sm:grid-cols-6 sm:gap-3">
          {actions.map((a) => (
            <Link key={a.href} href={a.href} className="group flex min-h-24 flex-col items-center justify-center gap-2 rounded-2xl border border-line bg-white p-2 text-center text-sm font-semibold text-brand-800 shadow-card transition hover:-translate-y-0.5 hover:shadow-lift active:scale-95">
              <span className={cx('flex h-11 w-11 items-center justify-center rounded-2xl text-white shadow-card', a.tone)}><Icon name={a.icon} className="h-6 w-6" /></span>
              <span className="min-w-0 [overflow-wrap:anywhere]">{t(a.label)}</span>
            </Link>
          ))}
        </div>
      )}

      <nav aria-label={t('stock.col.location')} className="scroll-x -mx-4 mb-4 px-4">
        <ul className="flex gap-2">
          {[{ key: 'all', name: t('stock.history.allPlaces'), type: 'all' }, ...data.mine].map((l) => (
            <li key={l.key}>
              <Link href={base({ loc: l.key })} aria-current={activeLoc === l.key ? 'page' : undefined}
                className={cx('inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-full px-4 text-sm font-semibold transition active:scale-95',
                  activeLoc === l.key ? 'bg-brand-700 text-white shadow-card' : 'border border-line bg-white text-brand-800 hover:border-brand-300')}>
                {l.type === 'warehouse' ? <Icon name="warehouse" className="h-4 w-4" /> : l.type === 'outlet' ? <Icon name="store" className="h-4 w-4" /> : null}{l.name}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t('stock.wh.stockValue')} value={inr(data.sum.value)} icon="wallet" hint={t('purchasing.stk.atAvgCost')} />
        <StatTile label={t('purchasing.stk.itemsInStock')} value={data.sum.items} icon="box" href={base({ tab: 'all' })} />
        <StatTile label={t('purchasing.stk.lowStock')} value={data.sum.low} icon="alert" tone={data.sum.low ? 'red' : 'green'} href={base({ tab: 'low' })} />
        <StatTile label={t('purchasing.stk.expiring7')} value={data.sum.expiring} icon="calendar" tone={data.sum.expiring ? 'saffron' : 'green'} href={base({ tab: 'expiry' })} />
      </div>

      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex gap-1 rounded-full border border-line bg-white p-1 shadow-card" role="tablist">
          {([['all', 'purchasing.stk.allStock'], ['low', 'purchasing.stk.lowStock'], ['expiry', 'purchasing.stk.expiring']] as const).map(([k, key]) => (
            <Link key={k} role="tab" aria-selected={tab === k} href={base({ tab: k })}
              className={cx('flex min-h-10 flex-1 items-center justify-center rounded-full px-4 text-sm font-semibold transition sm:flex-none',
                tab === k ? 'bg-saffron-500 text-brand-900' : 'text-stone-600 hover:text-brand-800')}>{t(key)}</Link>
          ))}
        </div>
        <form className="relative" role="search">
          {sp.loc && <input type="hidden" name="loc" value={sp.loc} />}
          {tab !== 'all' && <input type="hidden" name="tab" value={tab} />}
          <Icon name="search" className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-stone-400" />
          <input type="search" name="q" defaultValue={q} placeholder={t('stock.picker.searchItems')} aria-label={t('stock.picker.searchItems')}
            className="min-h-12 w-full rounded-full border border-stone-300 bg-white pl-11 pr-4 shadow-card outline-none focus:border-brand-500 focus:ring-4 focus:ring-brand-500/15 sm:w-72" />
        </form>
      </div>

      {data.short.length > 0 && (
        <Card className="mb-4">
          <h2 className="mb-1 font-display text-lg font-bold text-brand-800">{t('purchasing.stk.suggestions')}</h2>
          <p className="mb-3 text-sm text-muted">{t('purchasing.stk.suggestHint')}</p>
          <ul className="max-h-96 divide-y divide-line overflow-y-auto">
            {data.short.map((s) => (
              <li key={s.location_id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
                <div className="min-w-[10rem] flex-1">
                  <p className="inline-flex items-center gap-1.5 font-semibold text-brand-800 [overflow-wrap:anywhere]"><Icon name={s.location_type === 'warehouse' ? 'warehouse' : 'store'} className="h-4 w-4 shrink-0 text-muted" />{s.name}</p>
                  <p className="text-sm text-muted">{s.items === 1 ? t('purchasing.stk.lowOne') : t('purchasing.stk.lowN', { n: s.items })}</p>
                </div>
                {s.location_type === 'warehouse'
                  ? <LinkButton href={`/purchases/requests/new?suggest=${s.location_id}`} variant="secondary" icon="list">{t('purchasing.stk.suggestPr')}</LinkButton>
                  : <LinkButton href={`/orders/new?outlet=${s.location_id}&suggest=1`} variant="secondary" icon="cart">{t('purchasing.stk.suggestOrder')}</LinkButton>}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <ResponsiveList rows={data.rows} {...data.view} emptyIcon={tab === 'low' ? 'check' : tab === 'expiry' ? 'calendar' : 'box'} empty={empty}
        more={{ noun: tab === 'expiry' ? t('purchasing.stk.batches') : t('purchasing.stk.itemsNoun'), load: more.bind(null, sp) }} />
      <p className="mt-4 text-sm text-muted">{data.grouped && `${t('purchasing.stk.totalsHint')} `}{t('purchasing.stk.lowHint')} <Link href={`/stock?${new URLSearchParams({ ...(sp.loc ? { loc: sp.loc } : {}), zero: '1' })}`} className="font-semibold text-brand-700 underline">{t('purchasing.stk.showZero')}</Link></p>
    </>
  );
}
