import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { FilterBar, ResponsiveList, Tabs, morePage, type ListRow, type ListView } from '@/components/list';
import { Badge, PageHeader, StatTile, fmtDate, inr2 } from '@/components/ui';
import { withTenant, type Tx } from '@/lib/db';
import type { T } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';
import { LIST_SIZE, afterOf } from '@/lib/paging';
import { can } from '@/lib/permissions';
import { recipeCosts, salesTabs } from '@/lib/sales';
import { allowReadOnly, requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('sales.tab.recipes') };
}

type SP = Record<string, string | undefined>;

async function guard() {
  const ctx = await requireTenant(undefined, 'recipes');
  if (!can(ctx.permissions, 'recipes.manage') && !can(ctx.permissions, 'products.view')) redirect('/no-access');
  return ctx;
}

const margin = (price: string | null, cost: number | null) => {
  const p = price == null ? null : Number(price);
  return cost != null && p ? (p - cost) / p * 100 : null;
};

/** One page of menu items (LIMIT LIST_SIZE + 1): items without a recipe first, then by name; after the `after` cursor when given. */
async function listRows(tx: Tx, sp: SP, cost: Map<string, number>) {
  const q = (sp.q ?? '').trim(); const like = `%${q}%`;
  const after = afterOf(sp);
  const rows = await tx`
    SELECT count(*) OVER () AS total_count, p.id, p.name, p.sku, p.selling_price, u.code AS unit, r.version, r.created_at AS since, r.yield_qty,
           (SELECT count(*)::int FROM recipe_lines l WHERE l.recipe_id = r.id) AS materials
    FROM products p JOIN units u ON u.id = p.stock_unit_id LEFT JOIN recipes r ON r.product_id = p.id AND r.status = 'active'
    WHERE p.is_sellable AND p.status = 'active' AND (${q}::text = '' OR p.name ILIKE ${like} OR p.sku ILIKE ${like})
      AND (${after}::uuid IS NULL OR (r.id IS NOT NULL, p.name, p.id) > (SELECT EXISTS (SELECT 1 FROM recipes xr WHERE xr.product_id = x.id AND xr.status = 'active'), x.name, x.id
                                                                         FROM products x WHERE x.id = ${after}))
    ORDER BY (r.id IS NOT NULL), p.name, p.id LIMIT ${LIST_SIZE + 1}`;
  return rows.map((r) => { const c = cost.get(r.id) ?? null; return { ...r, cost: c, margin: margin(r.selling_price, c) }; });
}

const marginBadge = (t: T, m: number | null) => m == null ? null : <Badge tone={m < 50 ? 'red' : m < 65 ? 'amber' : 'green'}>{t('sales.recipes.margin', { pct: m.toFixed(0) })}</Badge>;
const view = (t: T): ListView<ListRow> => ({
  href: (r) => `/recipes/${r.id}`,
  mobileRow: (r) => ({ title: r.name, sub: r.version ? t('sales.recipes.mobileSub', { version: r.version, materials: r.materials, cost: r.cost != null ? inr2(r.cost) : '—' }) : t('sales.recipes.noRecipeYet'),
    value: r.selling_price != null ? inr2(r.selling_price) : '—', badge: r.version ? marginBadge(t, r.margin) : <Badge tone="red">{t('sales.noRecipe')}</Badge> }),
  columns: [
    { label: t('sales.recipes.menuItem'), primary: true, cell: (r) => r.name },
    { label: t('sales.col.recipe'), cell: (r) => r.version ? t('sales.recipes.since', { version: r.version, date: fmtDate(r.since, t.locale) }) : <span className="font-semibold text-red-700">{t('sales.recipes.notSet')}</span> },
    { label: t('sales.recipes.materials'), align: 'right', cell: (r) => r.materials ?? '—' },
    { label: t('sales.recipes.costUnit'), align: 'right', cell: (r) => r.cost != null ? inr2(r.cost) : '—' },
    { label: t('sales.recipes.menuPrice'), align: 'right', cell: (r) => r.selling_price != null ? `${inr2(r.selling_price)} / ${r.unit}` : '—' },
    { label: t('sales.recipes.marginCol'), badge: true, cell: (r) => marginBadge(t, r.margin) },
  ],
});

/** Infinite scroll: the next page with the same search. */
async function more(sp: SP, after: string) {
  'use server';
  allowReadOnly();
  const ctx = await guard();
  return morePage(await withTenant(ctx, async (tx) => listRows(tx, { ...sp, after }, await recipeCosts(tx))), view(await getT()));
}

export default async function RecipesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await guard();
  const t = await getT();
  const sp = { ...await searchParams };
  const q = (sp.q ?? '').trim(); const like = `%${q}%`;
  const d = await withTenant(ctx, async (tx) => {
    const cost = await recipeCosts(tx);
    // Tiles cover every matching item, not just the loaded page.
    const all = await tx<{ id: string; selling_price: string | null; has: boolean }[]>`
      SELECT p.id, p.selling_price, EXISTS (SELECT 1 FROM recipes r WHERE r.product_id = p.id AND r.status = 'active') AS has
      FROM products p WHERE p.is_sellable AND p.status = 'active' AND (${q}::text = '' OR p.name ILIKE ${like} OR p.sku ILIKE ${like})`;
    return { all: all.map((r) => ({ ...r, margin: margin(r.selling_price, cost.get(r.id) ?? null) })), rows: await listRows(tx, sp, cost) };
  });
  const missing = d.all.filter((r) => !r.has).length;
  const withMargin = d.all.filter((r) => r.margin != null);
  const avg = withMargin.length ? withMargin.reduce((a, r) => a + r.margin!, 0) / withMargin.length : null;
  const tabs = salesTabs(ctx.permissions, ctx.subscription?.features, t);
  return (
    <>
      <PageHeader title={t('sales.tab.recipes')} icon="chef" subtitle={t('sales.recipes.subtitle')} />
      {tabs.length > 1 && <Tabs tabs={tabs} active="/recipes" />}
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-3">
        <StatTile label={t('sales.recipes.menuItems')} value={d.all.length} icon="chef" />
        <StatTile label={t('sales.recipes.without')} value={missing} icon="alert" tone={missing ? 'red' : 'green'} hint={missing ? t('sales.recipes.addFirst') : t('sales.recipes.allSet')} />
        <StatTile label={t('sales.recipes.avgMargin')} value={avg == null ? '—' : `${avg.toFixed(0)}%`} icon="chart" hint={t('sales.recipes.avgHint')} />
      </div>
      <FilterBar hidden={{}} q={q} placeholder={t('sales.recipes.search')} />
      <ResponsiveList rows={d.rows} {...view(t)} emptyIcon="chef" empty={t('sales.recipes.empty')}
        more={{ noun: t('sales.recipes.noun'), load: more.bind(null, sp) }} />
    </>
  );
}
