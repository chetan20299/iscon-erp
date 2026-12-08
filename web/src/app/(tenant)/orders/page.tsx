import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Icon } from '@/components/icon';
import { FilterBar, ResponsiveList, morePage, type ListRow, type ListView } from '@/components/list';
import { Badge, PageHeader, StatTile, cx, fmtDate, inr, inr2 } from '@/components/ui';
import { withTenant, type Tx } from '@/lib/db';
import { orderStatus } from '@/lib/franchise';
import type { T } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';
import { myLocations } from '@/lib/inventory';
import { LIST_SIZE, afterOf } from '@/lib/paging';
import { can, type Permission } from '@/lib/permissions';
import { outletScope } from '@/lib/scope';
import { allowReadOnly, requireTenant, type TenantContext } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('orders.title') };
}

// Each tab is a work queue: what needs me next.
const TABS = {
  all: { label: 'orders.tab.all', status: null },
  approve: { label: 'orders.tab.approve', status: 'submitted' },
  pack: { label: 'orders.tab.pack', status: 'approved' },
  receive: { label: 'orders.tab.receive', status: 'dispatched' },
  done: { label: 'orders.tab.done', status: 'received' },
} as const;
type Tab = keyof typeof TABS;
const ORDER_PERMS: Permission[] = ['orders.place', 'orders.approve', 'orders.dispatch', 'orders.receive'];

type SP = Record<string, string | undefined>;

async function guard() {
  const ctx = await requireTenant(undefined, 'franchise_ordering');
  if (!ORDER_PERMS.some((x) => can(ctx.permissions, x))) redirect('/no-access');
  return ctx;
}

function filters(sp: SP) {
  const tab: Tab = sp.tab && sp.tab in TABS ? sp.tab as Tab : 'all';
  const q = (sp.q ?? '').trim();
  const outlet = sp.outlet && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sp.outlet) ? sp.outlet : '';
  return { tab, q, outlet, status: TABS[tab].status ?? '' };
}

// Warehouse staff see orders their warehouses supply; everyone else sees orders of outlets in their scope.
async function scopeOf(tx: Tx, ctx: TenantContext) {
  const p = ctx.permissions;
  const wids = (await myLocations(tx, ctx)).filter((l) => l.type === 'warehouse').map((l) => l.id);
  const packer = can(p, 'orders.dispatch') && !can(p, 'orders.approve') && !can(p, 'orders.place');
  return { sql: packer ? tx`f.warehouse_id = ANY(${wids}::uuid[])` : outletScope(tx, ctx) }; // wrapped: awaiting a bare fragment would run it
}

/** One page of orders (LIMIT LIST_SIZE + 1), after the `after` cursor when given. */
async function listRows(tx: Tx, ctx: TenantContext, sp: SP) {
  const { q, outlet, status } = filters(sp);
  const like = `%${q}%`;
  const after = afterOf(sp);
  return tx`
      SELECT count(*) OVER () AS total_count, f.id, f.number, f.status, f.total, f.created_at, f.needed_by, o.name AS outlet, w.name AS warehouse,
             (SELECT count(*)::int FROM franchise_order_lines l WHERE l.order_id = f.id) AS items
      FROM franchise_orders f JOIN outlets o ON o.id = f.outlet_id JOIN warehouses w ON w.id = f.warehouse_id
      WHERE ${(await scopeOf(tx, ctx)).sql} AND (${status}::text = '' OR f.status = ${status}) AND (${outlet}::text = '' OR f.outlet_id = ${outlet || null}::uuid)
        AND (${q}::text = '' OR f.number ILIKE ${like} OR o.name ILIKE ${like})
        AND (${after}::uuid IS NULL OR (f.created_at, f.id) < (SELECT x.created_at, x.id FROM franchise_orders x WHERE x.id = ${after}))
      ORDER BY f.created_at DESC, f.id DESC LIMIT ${LIST_SIZE + 1}`;
}

const view = (t: T): ListView<ListRow> => {
  const badge = (r: ListRow) => { const [label, tone] = orderStatus(t, r.status); return <Badge tone={tone}>{label}</Badge>; };
  return {
    href: (r) => `/orders/${r.id}`,
    mobileRow: (r) => ({ title: `${r.number} · ${r.outlet}`, sub: `${r.items === 1 ? t('orders.itemsOne') : t('orders.items', { count: r.items })} · ${fmtDate(r.created_at, t.locale)}`,
      value: inr(r.total), badge: badge(r) }),
    columns: [
      { label: t('orders.col.order'), primary: true, cell: (r) => r.number },
      { label: t('orders.col.outlet'), cell: (r) => r.outlet },
      { label: t('orders.col.from'), cell: (r) => r.warehouse },
      { label: t('orders.col.placed'), cell: (r) => fmtDate(r.created_at, t.locale) },
      { label: t('orders.col.neededBy'), cell: (r) => r.needed_by ? fmtDate(r.needed_by, t.locale) : '—' },
      { label: t('orders.col.items'), align: 'right', cell: (r) => r.items },
      { label: t('orders.col.estimate'), align: 'right', cell: (r) => inr2(r.total) },
      { label: t('orders.col.status'), badge: true, cell: badge },
    ],
  };
};

/** Infinite scroll: the next page with the same tab, search and scope. */
async function more(sp: SP, after: string) {
  'use server';
  allowReadOnly();
  const ctx = await guard();
  return morePage(await withTenant(ctx, (tx) => listRows(tx, ctx, { ...sp, after })), view(await getT()));
}

export default async function OrdersPage({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await guard();
  const t = await getT();
  const p = ctx.permissions;
  const sp = { ...await searchParams };
  const { tab, q, outlet } = filters(sp);

  const data = await withTenant(ctx, async (tx) => {
    const scope = (await scopeOf(tx, ctx)).sql;
    const [s] = await tx`SELECT count(*) FILTER (WHERE f.status = 'submitted')::int AS approve, count(*) FILTER (WHERE f.status = 'approved')::int AS pack,
        count(*) FILTER (WHERE f.status = 'dispatched')::int AS receive,
        coalesce(sum(f.total) FILTER (WHERE f.status NOT IN ('rejected','cancelled') AND f.created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata')), 0) AS month
      FROM franchise_orders f JOIN outlets o ON o.id = f.outlet_id WHERE ${scope}`;
    const rows = await listRows(tx, ctx, sp);
    return { s, rows };
  });
  const tiles = [
    can(p, 'orders.approve') && <StatTile key="a" label={t('orders.tile.approve')} value={data.s.approve} icon="clock" tone={data.s.approve ? 'saffron' : 'green'} href="/orders?tab=approve" />,
    can(p, 'orders.dispatch') && <StatTile key="p" label={t('orders.tile.pack')} value={data.s.pack} icon="box" tone={data.s.pack ? 'saffron' : 'green'} href="/orders?tab=pack" />,
    <StatTile key="r" label={t('orders.tile.onWay')} value={data.s.receive} icon="truck" href="/orders?tab=receive" hint={can(p, 'orders.receive') ? t('orders.tile.confirm') : undefined} />,
    <StatTile key="m" label={t('orders.tile.month')} value={inr(data.s.month)} icon="chart" />,
  ].filter(Boolean);

  return (
    <>
      <PageHeader title={t('orders.title')} icon="cart" subtitle={t('orders.subtitle')}
        action={can(p, 'orders.place') ? <Link href="/orders/new" className="inline-flex min-h-12 items-center gap-2 rounded-full bg-saffron-500 px-5 font-semibold text-brand-900 shadow-card active:scale-95"><Icon name="plus" className="h-5 w-5" />{t('orders.place')}</Link> : undefined} />
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">{tiles}</div>
      <nav aria-label={t('orders.queues')} className="scroll-x -mx-4 mb-4 px-4">
        <ul className="flex gap-2">
          {(Object.entries(TABS) as [Tab, (typeof TABS)[Tab]][]).map(([k, tb]) => (
            <li key={k}><Link href={`/orders?tab=${k}${outlet ? `&outlet=${outlet}` : ''}`} aria-current={tab === k ? 'page' : undefined}
              className={cx('inline-flex min-h-11 items-center whitespace-nowrap rounded-full px-4 text-sm font-semibold transition active:scale-95',
                tab === k ? 'bg-brand-700 text-white shadow-card' : 'border border-line bg-white text-brand-800 hover:border-brand-300')}>{t(tb.label)}</Link></li>
          ))}
        </ul>
      </nav>
      <FilterBar hidden={{ tab, ...(outlet ? { outlet } : {}) }} q={q} placeholder={t('orders.search')} />
      <ResponsiveList rows={data.rows} {...view(t)} emptyIcon="cart" empty={tab === 'all' ? t('orders.emptyAll') : t('orders.emptyQueue')}
        more={{ noun: t('orders.noun'), load: more.bind(null, sp) }} />
    </>
  );
}
