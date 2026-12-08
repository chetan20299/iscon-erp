import type { Metadata } from 'next';
import { FilterBar, ResponsiveList, Tabs, morePage, type ListRow, type ListView } from '@/components/list';
import { Badge, LinkButton, PageHeader, inr } from '@/components/ui';
import { LIST_SIZE, afterOf, totalOf } from '@/lib/paging';
import { withTenant, type Tx } from '@/lib/db';
import type { T } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';
import { PRODUCT_TYPES, opts, productTypeLabel, statusLabel, statusTone } from '@/lib/labels';
import { can } from '@/lib/permissions';
import { isOutletOnly } from '@/lib/scope';
import { allowReadOnly, requireTenant, type TenantContext } from '@/lib/session';
import { fmtQty } from '@/lib/units';
import { productTabs } from './fields';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('master.tab.products') };
}

type SP = Record<string, string | undefined>;
// Purchase price is head-office cost: not sent to outlet staff (audit M2).
const hideCost = (ctx: TenantContext) => isOutletOnly(ctx) && !can(ctx.permissions, 'products.manage');

const filters = (sp: SP) => ({ q: (sp.q ?? '').trim(), type: sp.type ?? '', category: sp.category ?? '', status: sp.status ?? 'active' });

/** One page of products (LIMIT LIST_SIZE + 1), after the `after` cursor when given. */
function listRows(tx: Tx, ctx: TenantContext, sp: SP) {
  const { q, type, category, status } = filters(sp);
  const like = `%${q}%`;
  const after = afterOf(sp);
  return tx`
      SELECT count(*) OVER() AS total_count, p.id, p.sku, p.name, p.product_type, p.status, CASE WHEN ${hideCost(ctx)}::boolean THEN NULL ELSE p.purchase_price END AS purchase_price, p.selling_price, p.reorder_level, p.gst_rate,
             c.name AS category, su.code AS stock_unit, pu.code AS purchase_unit,
             (SELECT v.name FROM vendor_products vp JOIN vendors v ON v.id = vp.vendor_id
              WHERE vp.product_id = p.id AND vp.is_preferred AND vp.status = 'active' LIMIT 1) AS preferred_vendor
      FROM products p
      LEFT JOIN product_categories c ON c.id = p.category_id
      JOIN units su ON su.id = p.stock_unit_id JOIN units pu ON pu.id = p.purchase_unit_id
      WHERE (${status}::text = 'all' OR p.status = ${status}::text)
        AND (${type}::text = '' OR p.product_type = ${type}::text)
        AND (${category}::text = '' OR p.category_id::text = ${category}::text)
        AND (${q}::text = '' OR p.name ILIKE ${like} OR p.sku ILIKE ${like} OR p.barcode = ${q}::text)
        AND (${after}::uuid IS NULL OR (p.product_type, p.name, p.id) > (SELECT x.product_type, x.name, x.id FROM products x WHERE x.id = ${after}))
      ORDER BY p.product_type, p.name, p.id LIMIT ${LIST_SIZE + 1}`;
}

const view = (t: T): ListView<ListRow> => ({
  href: (r) => `/products/${r.id}`,
  mobileRow: (r) => ({ title: r.name, sub: `${r.sku} · ${productTypeLabel(r.product_type, t)}${r.category ? ` · ${r.category}` : ''}`,
    value: r.selling_price ? inr(r.selling_price) : r.purchase_price != null ? `${inr(r.purchase_price)}/${r.purchase_unit}` : '',
    badge: r.status !== 'active' ? <Badge tone="gray">{t('master.status.inactive')}</Badge> : null }),
  columns: [
    { label: t('master.col.product'), primary: true, cell: (r) => r.name },
    { label: t('master.col.sku'), cell: (r) => <span className="font-mono text-sm">{r.sku}</span> },
    { label: t('master.f.type'), cell: (r) => <>{productTypeLabel(r.product_type, t)}{r.category ? ` · ${r.category}` : ''}</> },
    { label: t('master.col.buyPrice'), align: 'right', cell: (r) => r.purchase_price != null ? <>{inr(r.purchase_price)} / {r.purchase_unit}</> : '—' },
    { label: t('master.col.sellPrice'), align: 'right', cell: (r) => r.selling_price ? <>{inr(r.selling_price)} / {r.stock_unit}</> : '—' },
    { label: t('master.col.reorderAt'), align: 'right', cell: (r) => `${fmtQty(r.reorder_level)} ${r.stock_unit}` },
    { label: t('master.col.preferredVendor'), cell: (r) => r.preferred_vendor ?? '—' },
    { label: t('common.status'), badge: true, cell: (r) => <Badge tone={statusTone(r.status)}>{statusLabel(r.status, t)}</Badge> },
  ],
});

/** Infinite scroll: the next page with the same filters. */
async function more(sp: SP, after: string) {
  'use server';
  allowReadOnly();
  const ctx = await requireTenant('products.view');
  return morePage(await withTenant(ctx, (tx) => listRows(tx, ctx, { ...sp, after })), view(await getT()));
}

export default async function ProductsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await requireTenant('products.view');
  const sp = { ...await searchParams };
  const { q, type, category, status } = filters(sp);
  const t = await getT();
  const { rows, categories } = await withTenant(ctx, async (tx) => ({
    rows: await listRows(tx, ctx, sp),
    categories: await tx`SELECT id, name FROM product_categories WHERE status = 'active' ORDER BY name`,
  }));

  return (
    <>
      <PageHeader title={t('master.tab.products')} subtitle={t('master.products.subtitle', { count: totalOf(rows) })}
        action={can(ctx.permissions, 'products.manage') && <LinkButton href="/products/new">{t('master.products.add')}</LinkButton>} />
      <Tabs tabs={productTabs(t)} active="/products" />
      <FilterBar q={q} placeholder={t('master.products.search')} selects={[
        { name: 'type', label: t('master.f.type'), value: type, options: [{ value: '', label: t('master.allTypes') }, ...opts(PRODUCT_TYPES, t, 'master.productType')] },
        { name: 'category', label: t('master.f.category'), value: category, options: [{ value: '', label: t('master.allCategories') }, ...categories.map((c) => ({ value: c.id, label: c.name }))] },
        { name: 'status', label: t('common.status'), value: status, options: [{ value: 'active', label: t('master.status.active') }, { value: 'inactive', label: t('master.status.inactive') }, { value: 'all', label: t('common.all') }] },
      ]} />
      <ResponsiveList rows={rows} {...view(t)} empty={t('master.products.empty')} emptyIcon="tag"
        more={{ noun: t('master.noun.products'), load: more.bind(null, sp) }} />
    </>
  );
}
