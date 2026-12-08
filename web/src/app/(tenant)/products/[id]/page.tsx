import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { saveProductAction, saveVendorProductAction, uploadDocumentAction } from '@/app/actions/master';
import { ActionForm } from '@/components/action-form';
import { ResponsiveList } from '@/components/list';
import { Alert, BackLink, Badge, Card, PageHeader, SectionTitle, fmtDate, fmtDateTime, inr } from '@/components/ui';
import { Documents } from '@/components/uploads';
import { withTenant } from '@/lib/db';
import { listDocuments } from '@/lib/documents';
import { MOVEMENT_LABELS, inLocations, myLocations } from '@/lib/inventory';
import { getT } from '@/lib/i18n/server';
import { productTypeLabel } from '@/lib/labels';
import { can } from '@/lib/permissions';
import { hasFeature } from '@/lib/plans';
import { isOutletOnly } from '@/lib/scope';
import { requireTenant } from '@/lib/session';
import { autoFactor, fmtQty } from '@/lib/units';
import { productFormOptions } from '../data';
import { productSections } from '../fields';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('master.col.product') };
}

export default async function ProductPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }>;
}) {
  const ctx = await requireTenant('products.view');
  const t = await getT();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const vendorsOn = hasFeature(ctx.subscription?.features, 'vendors') && can(ctx.permissions, 'vendors.view');

  const data = await withTenant(ctx, async (tx) => {
    const [p] = await tx`SELECT p.*, su.name AS stock_unit_name, su.code AS stock_unit_code FROM products p JOIN units su ON su.id = p.stock_unit_id WHERE p.id = ${id}`;
    if (!p) return null;
    const conv = await tx<{ unit_id: string; factor: string }[]>`SELECT unit_id, factor FROM product_units WHERE product_id = ${id}`;
    const sources = vendorsOn ? await tx`
      SELECT vp.id, vp.price, vp.is_preferred, vp.lead_time_days, vp.min_order_qty, vp.status, vp.vendor_id, vp.unit_id,
             v.name AS vendor, v.code AS vendor_code, u.code AS unit, coalesce(pu.factor, 1) AS factor,
             (SELECT h.price FROM vendor_price_history h WHERE h.vendor_product_id = vp.id ORDER BY h.changed_at DESC OFFSET 1 LIMIT 1) AS previous_price,
             vp.updated_at
      FROM vendor_products vp JOIN vendors v ON v.id = vp.vendor_id JOIN units u ON u.id = vp.unit_id
      LEFT JOIN product_units pu ON pu.product_id = vp.product_id AND pu.unit_id = vp.unit_id
      WHERE vp.product_id = ${id} ORDER BY vp.status, vp.price / coalesce(pu.factor, 1)` : [];
    const vendors = vendorsOn ? await tx`SELECT id, name, code FROM vendors WHERE status = 'active' ORDER BY name` : [];
    const locs = can(ctx.permissions, 'inventory.view') ? await myLocations(tx, ctx) : [];
    const stock = locs.length ? await tx`
      SELECT b.location_type || b.location_id AS id, b.location_type, coalesce(w.name, o.name) AS location, b.qty, b.avg_cost, b.qty * b.avg_cost AS value
      FROM stock_balances b LEFT JOIN warehouses w ON w.id = b.warehouse_id LEFT JOIN outlets o ON o.id = b.outlet_id
      WHERE b.product_id = ${id} AND ${inLocations(tx, locs)} ORDER BY b.location_type DESC, location` : [];
    const ledger = locs.length ? await tx`
      SELECT l.id, l.movement_id, m.number, m.movement_type, l.qty, l.balance_after, l.created_at, coalesce(w.name, o.name) AS location
      FROM stock_ledger l JOIN stock_movements m ON m.id = l.movement_id
      LEFT JOIN warehouses w ON w.id = l.warehouse_id LEFT JOIN outlets o ON o.id = l.outlet_id
      WHERE l.product_id = ${id} AND ${inLocations(tx, locs, 'l')} ORDER BY l.id DESC LIMIT 15` : [];
    return { p, conv, sources, vendors, stock, ledger, showStock: locs.length > 0, docs: await listDocuments(tx, 'product', id), opts: await productFormOptions(tx) };
  });
  if (!data) notFound();
  const { p, opts } = data;
  const manage = can(ctx.permissions, 'products.manage');
  // Purchase price is head-office cost: outlet staff see the franchise price only.
  const hideCost = isOutletOnly(ctx) && !manage;
  const sections = productSections(opts, t).map((s) => hideCost ? { ...s, fields: s.fields.filter((f) => f.name !== 'purchasePrice') } : s);
  const factorOf = (unitId: string) => data.conv.find((c) => c.unit_id === unitId)?.factor ?? '';

  // Units a vendor may sell this product in: stock unit, its saved conversions, and auto-convertible ones.
  const stock = opts.units.find((u) => u.id === p.stock_unit_id)!;
  const sellUnits = opts.units.filter((u) => u.id === stock.id || data.conv.some((c) => c.unit_id === u.id) || autoFactor(u, stock) !== null);

  return (
    <div className="w-full space-y-4">
      <div className="flex items-start gap-4">
        {p.image_document_id && (
          // eslint-disable-next-line @next/next/no-img-element -- private, authenticated image; next/image cannot optimise it
          <img src={`/api/v1/documents/${p.image_document_id}`} alt="" className="h-20 w-20 shrink-0 rounded-xl border border-line object-cover sm:h-24 sm:w-24" />
        )}
        <div className="min-w-0 flex-1">
          <PageHeader back={<BackLink href="/products">{t('master.products.all')}</BackLink>} title={p.name} subtitle={<><span className="font-mono">{p.sku}</span> · {productTypeLabel(p.product_type, t)} · {t('master.pd.stockIn', { unit: p.stock_unit_name })}</>}
            action={<Badge tone={p.status === 'active' ? 'green' : 'gray'}>{t(p.status === 'active' ? 'master.status.active' : 'master.status.inactive')}</Badge>} />
        </div>
      </div>
      {data.showStock && p.product_type !== 'finished' && (
        <section id="stock" className="scroll-mt-20 space-y-3">
          <SectionTitle action={<Link href="/stock/movements" className="text-sm font-semibold text-brand-700 underline">{t('master.pd.allHistory')}</Link>}>
            {t('master.pd.byLocation')} <span className="text-base font-semibold text-muted">{t('master.pd.total', { qty: fmtQty(data.stock.reduce((n, b) => n + Number(b.qty), 0)), unit: p.stock_unit_code })}</span>
          </SectionTitle>
          <ResponsiveList rows={data.stock} emptyIcon="box" empty={t('master.pd.noStock')}
            columns={[
              { label: t('master.col.location'), primary: true, cell: (r) => r.location },
              { label: t('master.col.quantity'), align: 'right', cell: (r) => <strong>{fmtQty(r.qty)} {p.stock_unit_code}</strong> },
              { label: t('master.col.avgCost'), align: 'right', cell: (r) => `₹${Number(r.avg_cost).toFixed(2)}` },
              { label: t('master.col.value'), align: 'right', cell: (r) => inr(r.value) },
              { label: t('common.status'), badge: true, cell: (r) => Number(r.qty) <= 0 ? <Badge tone="red">{t('master.badge.out')}</Badge>
                  : r.location_type === 'warehouse' && Number(p.reorder_level) > 0 && Number(r.qty) <= Number(p.reorder_level) ? <Badge tone="amber">{t('master.badge.low')}</Badge> : <Badge tone="green">{t('master.badge.ok')}</Badge> },
            ]} />
          {data.ledger.length > 0 && (
            <Card className="p-0 sm:p-0">
              <p className="border-b border-line px-4 py-3 font-semibold text-brand-800">{t('master.pd.recent')}</p>
              <ul className="divide-y divide-line">
                {data.ledger.map((l) => (
                  <li key={l.id}>
                    <Link href={`/stock/movements/${l.movement_id}`} className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-saffron-50/50">
                      <span className="min-w-0 [overflow-wrap:anywhere]"><span className="font-medium">{t.dyn(`movement.${l.movement_type}`, MOVEMENT_LABELS[l.movement_type] ?? l.movement_type)}</span> <span className="font-mono text-sm text-muted">{l.number}</span>
                        <span className="block text-sm text-muted">{l.location} · {fmtDateTime(l.created_at, t.locale)}</span></span>
                      <span className="shrink-0 text-right"><span className={Number(l.qty) > 0 ? 'font-semibold text-emerald-700' : 'font-semibold text-red-700'}>{Number(l.qty) > 0 ? '+' : ''}{fmtQty(l.qty)}</span>
                        <span className="block text-xs text-muted">{t('master.bal', { value: fmtQty(l.balance_after) })}</span></span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </section>
      )}
      {(await searchParams).saved && <Alert tone="green">{t('master.pd.saved')}</Alert>}

      <ActionForm action={saveProductAction} sections={sections} units={opts.units} readOnly={!manage}
        submitLabel={t('master.saveChanges')} hidden={{ id: p.id }}
        values={{
          name: p.name, productType: p.product_type, categoryId: p.category_id, brandId: p.brand_id, sku: p.sku, barcode: p.barcode,
          description: p.description, stockUnitId: p.stock_unit_id, purchaseUnitId: p.purchase_unit_id, consumptionUnitId: p.consumption_unit_id,
          purchaseFactor: factorOf(p.purchase_unit_id), consumptionFactor: factorOf(p.consumption_unit_id),
          purchasePrice: hideCost ? undefined : p.purchase_price, isSellable: p.is_sellable, sellingPrice: p.selling_price, gstRate: String(Number(p.gst_rate)),
          hsnCode: p.hsn_code, isOrderable: p.is_orderable, franchisePrice: p.franchise_price, minStock: p.min_stock, maxStock: p.max_stock, reorderLevel: p.reorder_level,
          reorderQty: p.reorder_qty, trackBatches: p.track_batches, trackExpiry: p.track_expiry, shelfLifeDays: p.shelf_life_days, status: p.status,
        }} />

      {vendorsOn && (
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">{t('master.pd.suppliers')}</h2>
          <p className="text-muted">{t('master.pd.compared', { unit: p.stock_unit_name })}</p>
          <ResponsiveList rows={data.sources} href={(r) => `/vendors/${r.vendor_id}`}
            empty={t('master.pd.noVendor')}
            columns={[
              { label: t('master.col.vendor'), primary: true, cell: (r) => r.vendor },
              { label: t('master.l.price'), align: 'right', cell: (r) => `${inr(r.price)} / ${r.unit}` },
              { label: t('master.col.per', { unit: p.stock_unit_code }), align: 'right', cell: (r) => `₹${(Number(r.price) / Number(r.factor)).toFixed(2)}` },
              { label: t('master.col.change'), cell: (r) => r.previous_price
                ? <span className={Number(r.price) > Number(r.previous_price) ? 'text-red-700' : 'text-green-700'}>
                    {Number(r.price) > Number(r.previous_price) ? '▲' : '▼'} {t('master.pd.from', { amount: inr(r.previous_price) })}</span> : '—' },
              { label: t('master.col.delivery'), cell: (r) => r.lead_time_days != null ? t('master.days', { days: r.lead_time_days }) : '—' },
              { label: t('master.col.updated'), cell: (r) => fmtDate(r.updated_at, t.locale) },
              { label: t('common.status'), badge: true, cell: (r) => r.status !== 'active' ? <Badge>{t('master.status.inactive')}</Badge> : r.is_preferred ? <Badge tone="green">{t('master.badge.preferred')}</Badge> : <Badge tone="blue">{t('master.status.active')}</Badge> },
            ]} />
          {can(ctx.permissions, 'vendors.manage') && data.vendors.length > 0 && (
            <ActionForm action={saveVendorProductAction} submitLabel={t('master.pd.saveVendorPrice')} hidden={{ productId: p.id }}
              values={{ unitId: p.purchase_unit_id, status: 'active' }}
              sections={[{ title: t('master.pd.vpTitle'), description: t('master.pd.vpDesc'), fields: [
                { name: 'vendorId', label: t('master.col.vendor'), type: 'select', required: true, options: [{ value: '', label: t('master.choose') }, ...data.vendors.map((v) => ({ value: v.id, label: `${v.name} (${v.code})` }))] },
                { name: 'unitId', label: t('master.col.unit'), type: 'select', required: true, options: sellUnits.map((u) => ({ value: u.id, label: u.name })) },
                { name: 'price', label: t('master.f.priceUnit'), type: 'number', inputMode: 'decimal', step: 'any', min: 0, required: true },
                { name: 'leadTimeDays', label: t('master.f.deliveryDays'), type: 'number', inputMode: 'numeric', min: 0 },
                { name: 'minOrderQty', label: t('master.f.minOrderQty'), type: 'number', inputMode: 'decimal', step: 'any', min: 0 },
                { name: 'vendorSku', label: t('master.f.vendorSku') },
                { name: 'isPreferred', label: t('master.f.isPreferred'), type: 'checkbox', wide: true },
              ] }]} />
          )}
        </section>
      )}

      <Card>
        <h2 className="mb-3 text-xl font-semibold">{t('master.docs.photosDocs')}</h2>
        <Documents action={uploadDocumentAction.bind(null, 'product', p.id)} docs={data.docs} canUpload={manage}
          labels={['Product photo', 'Specification', 'Lab / quality report', 'Other']} />
      </Card>
      <p className="text-sm text-muted">{t('master.pd.footer', { min: fmtQty(p.min_stock), reorder: fmtQty(p.reorder_level), unit: p.stock_unit_code })}</p>
    </div>
  );
}
