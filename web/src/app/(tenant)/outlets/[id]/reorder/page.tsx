import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { saveOutletReorderAction } from '@/app/actions/reorder';
import { ReorderLevelsForm } from '@/components/reorder-forms';
import { BackLink, EmptyState, PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { isUuid } from '@/lib/paging';
import { outletScope } from '@/lib/scope';
import { requireTenant } from '@/lib/session';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('purchasing.outletReorder') };
}

export default async function OutletReorderPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireTenant('inventory.reorder');
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const data = await withTenant(ctx, async (tx) => {
    const [o] = await tx`SELECT o.id, o.name, o.code FROM outlets o WHERE o.id = ${id} AND ${outletScope(tx, ctx)}`;
    if (!o) return null;
    // Items an outlet can stock and order; items already given a level come first.
    const rows = await tx`
      SELECT p.id, p.name, p.sku, u.code AS unit, coalesce(b.qty, 0) AS stock, coalesce(r.reorder_level, 0) AS level, r.reorder_qty AS qty
      FROM products p JOIN units u ON u.id = p.stock_unit_id
      LEFT JOIN stock_balances b ON b.product_id = p.id AND b.location_type = 'outlet' AND b.location_id = ${id}
      LEFT JOIN outlet_reorder_levels r ON r.outlet_id = ${id} AND r.product_id = p.id
      WHERE p.status = 'active' AND p.product_type <> 'finished' AND (p.is_orderable OR r.reorder_level > 0)
      ORDER BY coalesce(r.reorder_level, 0) > 0 DESC, p.name`;
    return { o, rows: rows.map((r) => ({ id: r.id as string, name: r.name as string, sku: r.sku as string, unit: r.unit as string,
      stock: Number(r.stock), level: Number(r.level), qty: r.qty == null ? null : Number(r.qty) })) };
  });
  if (!data) notFound();
  const t = await getT();
  return (
    <div className="w-full">
      <PageHeader back={<BackLink href={`/outlets/${id}`}>{data.o.name}</BackLink>} title={t('purchasing.reorderLevels')} icon="alert"
        subtitle={t('purchasing.reorderSub')} />
      {data.rows.length === 0
        ? <EmptyState icon="tag" title={t('purchasing.noItemsSet')}>{t('purchasing.addOrderable')}</EmptyState>
        : <ReorderLevelsForm action={saveOutletReorderAction} outletId={id} rows={data.rows} />}
    </div>
  );
}
