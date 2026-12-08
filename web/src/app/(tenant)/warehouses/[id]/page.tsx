import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { saveBinAction, saveWarehouseAction, uploadDocumentAction } from '@/app/actions/master';
import { ActionForm } from '@/components/action-form';
import { ResponsiveList } from '@/components/list';
import { Alert, Badge, Card, PageHeader, StatTile, inr } from '@/components/ui';
import { Documents } from '@/components/uploads';
import { withTenant } from '@/lib/db';
import { listDocuments } from '@/lib/documents';
import { statusLabel, statusTone } from '@/lib/labels';
import { can } from '@/lib/permissions';
import { warehouseScope } from '@/lib/scope';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';
import { locationOptions, warehouseSections } from '../fields';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('stock.wh.one') };
}

export default async function WarehousePage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }>;
}) {
  const ctx = await requireTenant('inventory.move');
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const data = await withTenant(ctx, async (tx) => {
    const [w] = await tx`SELECT * FROM warehouses w WHERE w.id = ${id} AND ${warehouseScope(tx, ctx)}`;
    if (!w) return null;
    return {
      w,
      bins: await tx`SELECT id, code, description, status FROM warehouse_bins WHERE warehouse_id = ${id} ORDER BY status, code`,
      outlets: await tx`SELECT id, code, name FROM outlets WHERE supply_warehouse_id = ${id} AND status = 'active' ORDER BY name`,
      docs: await listDocuments(tx, 'warehouse', id),
      opts: await locationOptions(tx),
      n: (await tx`SELECT coalesce((SELECT sum(qty * avg_cost) FROM stock_balances WHERE location_type = 'warehouse' AND location_id = ${id}), 0) AS value,
        (SELECT count(*)::int FROM stock_balances WHERE location_type = 'warehouse' AND location_id = ${id} AND qty > 0) AS items,
        (SELECT count(*)::int FROM purchase_orders WHERE warehouse_id = ${id} AND status IN ('approved','sent','partly_received')) AS to_receive,
        (SELECT count(*)::int FROM franchise_orders WHERE warehouse_id = ${id} AND status = 'approved') AS to_dispatch`)[0],
    };
  });
  if (!data) notFound();
  const { w } = data;
  const manage = can(ctx.permissions, 'warehouses.manage');
  const t = await getT();

  return (
    <div className="w-full space-y-4">
      <Link href="/warehouses" className="font-semibold text-brand-700 underline">{t('stock.wh.all')}</Link>
      <PageHeader title={w.name} subtitle={<><span className="font-mono">{w.code}</span>{w.city ? ` · ${w.city}` : ''}</>}
        action={<Badge tone={statusTone(w.status)}>{t.dyn(`common.${w.status}`, statusLabel(w.status))}</Badge>} />
      {(await searchParams).saved && <Alert tone="green">{t('stock.wh.saved')}</Alert>}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <StatTile label={t('stock.wh.stockValue')} value={inr(data.n.value)} icon="box" href={`/stock?loc=warehouse:${w.id}`} hint={t('stock.wh.itemsInStock', { count: data.n.items })} />
        <StatTile label={t('stock.wh.poToReceive')} value={data.n.to_receive} icon="truck" href="/purchases?tab=orders&status=open" />
        <StatTile label={t('stock.wh.toPack')} value={data.n.to_dispatch} icon="cart" tone={data.n.to_dispatch ? 'saffron' : 'brand'} href="/orders?tab=pack" />
      </div>

      <ActionForm action={saveWarehouseAction} sections={warehouseSections(data.opts, t)} readOnly={!manage} submitLabel={t('stock.wh.saveChanges')} hidden={{ id: w.id }}
        values={{ name: w.name, code: w.code, brandId: w.brand_id, managerUserId: w.manager_user_id, phone: w.phone, status: w.status,
          address: w.address, state: w.state, city: w.city, pincode: w.pincode, gstin: w.gstin }} />

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">{t('stock.wh.bins')}</h2>
        <p className="text-muted">{t('stock.wh.binsHelp')}</p>
        <ResponsiveList rows={data.bins} empty={t('stock.wh.noBins')}
          columns={[
            { label: t('stock.wh.bin'), primary: true, cell: (r) => <span className="font-mono">{r.code}</span> },
            { label: t('stock.wh.description'), cell: (r) => r.description || '—' },
            { label: t('common.status'), badge: true, cell: (r) => <Badge tone={statusTone(r.status)}>{t.dyn(`common.${r.status}`, statusLabel(r.status))}</Badge> },
          ]} />
        {manage && (
          <ActionForm action={saveBinAction} submitLabel={t('stock.wh.addBin')} hidden={{ warehouseId: w.id }}
            sections={[{ title: t('stock.wh.newBin'), fields: [
              { name: 'code', label: t('stock.wh.binCode'), required: true, uppercase: true, placeholder: 'A-01-03' },
              { name: 'description', label: t('stock.wh.description'), placeholder: t('stock.wh.binPlaceholder') },
            ] }]} />
        )}
      </section>

      {data.outlets.length > 0 && (
        <Card>
          <h2 className="mb-2 text-xl font-semibold">{t('stock.wh.outletsSupplied')}</h2>
          <ul className="flex flex-wrap gap-2">
            {data.outlets.map((o) => <li key={o.id}><Link href={`/outlets/${o.id}`} className="inline-block rounded-full border border-line px-3 py-1.5 font-medium">{o.name}</Link></li>)}
          </ul>
        </Card>
      )}

      <Card>
        <h2 className="mb-3 text-xl font-semibold">{t('stock.wh.documents')}</h2>
        <Documents action={uploadDocumentAction.bind(null, 'warehouse', w.id)} docs={data.docs} canUpload={manage}
          labels={['Rent agreement', 'FSSAI licence', 'Fire NOC', 'Photo', 'Other']} />
      </Card>
    </div>
  );
}
