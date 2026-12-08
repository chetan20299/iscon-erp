import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { PostedToast } from '@/components/stock-forms';
import { FilterBar, ResponsiveList, Tabs, morePage, type ListRow, type ListView } from '@/components/list';
import { Alert, Badge, LinkButton, PageHeader, StatTile, fmtDate, inr, inr2 } from '@/components/ui';
import { withTenant, type Tx } from '@/lib/db';
import type { T } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';
import { LIST_SIZE, afterOf } from '@/lib/paging';
import { can } from '@/lib/permissions';
import { istToday, salesSource, salesTabs } from '@/lib/sales';
import { outletScope } from '@/lib/scope';
import { allowReadOnly, requireTenant, type TenantContext } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('sales.title') };
}

type SP = Record<string, string | undefined>;

async function guard() {
  const ctx = await requireTenant();
  if (!can(ctx.permissions, 'sales.record') && !can(ctx.permissions, 'sales.import')) redirect('/no-access');
  return ctx;
}

function filters(sp: SP) {
  const q = (sp.q ?? '').trim();
  const outlet = sp.outlet && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sp.outlet) ? sp.outlet : '';
  return { q, outlet };
}

/** One page of sales entries (LIMIT LIST_SIZE + 1), after the `after` cursor when given. */
function listRows(tx: Tx, ctx: TenantContext, sp: SP) {
  const { q, outlet } = filters(sp);
  const like = `%${q}%`;
  const after = afterOf(sp);
  return tx`
      SELECT count(*) OVER() AS total_count, e.id, e.number, e.business_date, e.source, e.net, e.status, o.name AS outlet,
             (SELECT sum(qty) FROM sales_lines l WHERE l.entry_id = e.id) AS units
      FROM sales_entries e JOIN outlets o ON o.id = e.outlet_id
      WHERE ${outletScope(tx, ctx)} AND (${outlet}::text = '' OR o.id = ${outlet || null}::uuid) AND (${q}::text = '' OR e.number ILIKE ${like} OR o.name ILIKE ${like})
        AND (${after}::uuid IS NULL OR (e.business_date, e.created_at, e.id) < (SELECT x.business_date, x.created_at, x.id FROM sales_entries x WHERE x.id = ${after}))
      ORDER BY e.business_date DESC, e.created_at DESC, e.id DESC LIMIT ${LIST_SIZE + 1}`;
}

const view = (t: T): ListView<ListRow> => ({
  href: (r) => `/sales/${r.id}`,
  mobileRow: (r) => ({ title: r.outlet, sub: `${r.number} · ${fmtDate(r.business_date, t.locale)} · ${salesSource(t, r.source)}`, value: inr(r.net),
    badge: r.status === 'reversed' ? <Badge tone="gray">{t('sales.reversed')}</Badge> : null }),
  columns: [
    { label: t('sales.col.entry'), primary: true, cell: (r) => r.number },
    { label: t('sales.col.outlet'), cell: (r) => r.outlet },
    { label: t('common.date'), cell: (r) => fmtDate(r.business_date, t.locale) },
    { label: t('sales.col.from'), cell: (r) => salesSource(t, r.source) },
    { label: t('sales.col.itemsSold'), align: 'right', cell: (r) => Number(r.units) },
    { label: t('sales.col.sales'), align: 'right', cell: (r) => inr2(r.net) },
    { label: t('common.status'), badge: true, cell: (r) => r.status === 'reversed' ? <Badge tone="gray">{t('sales.reversed')}</Badge> : <Badge tone="green">{t('sales.posted')}</Badge> },
  ],
});

/** Infinite scroll: the next page with the same search and scope. */
async function more(sp: SP, after: string) {
  'use server';
  allowReadOnly();
  const ctx = await guard();
  return morePage(await withTenant(ctx, (tx) => listRows(tx, ctx, { ...sp, after })), view(await getT()));
}

export default async function SalesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await guard();
  const t = await getT();
  const p = ctx.permissions;
  const sp = { ...await searchParams };
  const { q, outlet } = filters(sp);
  const today = istToday();
  const d = await withTenant(ctx, async (tx) => {
    const scope = outletScope(tx, ctx);
    const [s] = await tx`
      SELECT coalesce(sum(e.net) FILTER (WHERE e.business_date = ${today}), 0) AS today,
             coalesce(sum(e.net) FILTER (WHERE e.business_date >= date_trunc('month', ${today}::date)), 0) AS month,
             coalesce((SELECT sum(l.qty) FROM sales_lines l JOIN sales_entries x ON x.id = l.entry_id JOIN outlets o ON o.id = x.outlet_id
                       WHERE x.status = 'posted' AND x.business_date = ${today} AND ${scope}), 0) AS units_today,
             (SELECT count(*)::int FROM products pr WHERE pr.is_sellable AND pr.status = 'active'
                AND NOT EXISTS (SELECT 1 FROM recipes r WHERE r.product_id = pr.id AND r.status = 'active')) AS no_recipe
      FROM sales_entries e JOIN outlets o ON o.id = e.outlet_id WHERE e.status = 'posted' AND ${scope}`;
    const missing = await tx<{ name: string }[]>`
      SELECT o.name FROM outlets o WHERE o.status = 'active' AND ${scope}
        AND NOT EXISTS (SELECT 1 FROM sales_entries e WHERE e.outlet_id = o.id AND e.business_date = ${today} AND e.status = 'posted') ORDER BY o.name`;
    const rows = await listRows(tx, ctx, sp);
    return { s, missing, rows };
  });
  const tabs = salesTabs(p, ctx.subscription?.features, t);
  return (
    <>
      {sp.imported && <PostedToast text={Number(sp.skipped) ? t('sales.importedSkipped', { count: Number(sp.imported), skipped: Number(sp.skipped) }) : t('sales.imported', { count: Number(sp.imported) })} />}
      <PageHeader title={t('sales.title')} icon="chef" subtitle={t('sales.subtitle')}
        action={can(p, 'sales.record') && <LinkButton href={`/sales/new${outlet ? `?outlet=${outlet}` : ''}`} variant="accent" icon="plus">{t('sales.enterSales')}</LinkButton>} />
      {tabs.length > 1 && <Tabs tabs={tabs} active="/sales" />}
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t('sales.today')} value={inr(d.s.today)} icon="wallet" hint={t('sales.sold', { count: Number(d.s.units_today) })} />
        <StatTile label={t('sales.thisMonth')} value={inr(d.s.month)} icon="chart" />
        <StatTile label={t('sales.notEnteredToday')} value={d.missing.length} icon="clock" tone={d.missing.length ? 'saffron' : 'green'} hint={d.missing.length ? t('sales.outletsWithout') : t('sales.allEntered')} />
        {can(p, 'recipes.manage') && <StatTile label={t('sales.noRecipeItems')} value={d.s.no_recipe} icon="alert" tone={d.s.no_recipe ? 'red' : 'green'} href="/recipes" hint={t('sales.cannotCheck')} />}
      </div>
      {d.missing.length > 0 && d.missing.length <= 12 && <div className="mb-4"><Alert tone="amber" title={t('sales.noSalesToday')}>{d.missing.map((m) => m.name).join(', ')}</Alert></div>}
      <FilterBar hidden={outlet ? { outlet } : {}} q={q} placeholder={t('sales.searchPlaceholder')} />
      <ResponsiveList rows={d.rows} {...view(t)} emptyIcon="chef" empty={t('sales.empty')} more={{ noun: t('sales.noun'), load: more.bind(null, sp) }} />
    </>
  );
}
