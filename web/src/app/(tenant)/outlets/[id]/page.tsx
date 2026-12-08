import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { saveOutletAction, uploadDocumentAction } from '@/app/actions/master';
import { ActionForm } from '@/components/action-form';
import { Alert, Badge, Card, PageHeader, StatTile, inr } from '@/components/ui';
import { outletDues } from '@/lib/franchise';
import { Documents } from '@/components/uploads';
import { withTenant } from '@/lib/db';
import { listDocuments } from '@/lib/documents';
import { outletTypeLabel, statusLabel, statusTone } from '@/lib/labels';
import { getT } from '@/lib/i18n/server';
import { can } from '@/lib/permissions';
import { outletScope } from '@/lib/scope';
import { requireTenant } from '@/lib/session';
import { locationOptions } from '../../warehouses/fields';
import { outletSections } from '../fields';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('purchasing.outlet') };
}

export default async function OutletPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }>;
}) {
  const ctx = await requireTenant('outlets.view');
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const data = await withTenant(ctx, async (tx) => {
    const [o] = await tx`
      SELECT o.*, u.full_name AS owner_name, u.phone AS owner_phone, w.name AS warehouse_name
      FROM outlets o LEFT JOIN users u ON u.id = o.franchise_owner_id LEFT JOIN warehouses w ON w.id = o.supply_warehouse_id
      WHERE o.id = ${id} AND ${outletScope(tx, ctx)}`;
    if (!o) return null;
    const staff = await tx`
      SELECT m.id, u.full_name, r.name AS role FROM memberships m JOIN users u ON u.id = m.user_id JOIN roles r ON r.id = m.role_id
      WHERE m.status = 'active' AND ${id}::uuid = ANY(m.outlet_ids) ORDER BY u.full_name`;
    const [k] = await tx`SELECT coalesce(sum(qty * avg_cost), 0) AS value, count(*) FILTER (WHERE qty > 0)::int AS items
      FROM stock_balances WHERE location_type = 'outlet' AND location_id = ${id}`;
    const [f] = await tx`SELECT count(*) FILTER (WHERE status IN ('submitted','approved','dispatched'))::int AS open_orders,
      count(*) FILTER (WHERE status = 'dispatched')::int AS on_way FROM franchise_orders WHERE outlet_id = ${id}`;
    const dues = await outletDues(tx, id);
    const [sale] = await tx`SELECT coalesce(sum(net) FILTER (WHERE business_date = (now() AT TIME ZONE 'Asia/Kolkata')::date), 0) AS today,
      coalesce(sum(net) FILTER (WHERE business_date >= date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata')), 0) AS month
      FROM sales_entries WHERE outlet_id = ${id} AND status = 'posted'`;
    return { o, staff, k, f, dues, sale, docs: await listDocuments(tx, 'outlet', id), opts: await locationOptions(tx) };
  });
  if (!data) notFound();
  const { o } = data;
  const manage = can(ctx.permissions, 'outlets.manage');
  const owners = data.opts.members.filter((m) => m.code === 'franchise_owner');
  const t = await getT();

  return (
    <div className="w-full space-y-4">
      <Link href="/outlets" className="font-semibold text-brand-700 underline">← {t('nav:/outlets')}</Link>
      <PageHeader title={o.name} subtitle={<><span className="font-mono">{o.code}</span> · {outletTypeLabel(o.outlet_type, t)}{o.locality ? ` · ${o.locality}` : ''}</>}
        action={<Badge tone={statusTone(o.status)}>{statusLabel(o.status, t)}</Badge>} />
      {(await searchParams).saved && <Alert tone="green">{t('purchasing.outletSaved')}</Alert>}

      <Card>
        <dl className="grid gap-3 sm:grid-cols-3">
          <div><dt className="text-sm text-muted">{t('purchasing.franchiseOwner')}</dt><dd className="font-medium">{o.ownership === 'company' ? t('purchasing.companyOutlet') : o.owner_name ?? t('stock.wh.notAssigned')}{o.owner_phone ? ` · ${o.owner_phone}` : ''}</dd></div>
          <div><dt className="text-sm text-muted">{t('purchasing.suppliedFrom')}</dt><dd className="font-medium">{o.warehouse_name ?? '—'}</dd></div>
          <div><dt className="text-sm text-muted">{t('purchasing.staffAssigned')}</dt><dd className="font-medium">{data.staff.length ? data.staff.map((s) => s.full_name).join(', ') : t('common.none')}</dd></div>
        </dl>
      </Card>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {can(ctx.permissions, 'inventory.view')
          ? <StatTile label={t('purchasing.stockAtOutlet')} value={inr(data.k.value)} icon="box" href={`/stock?loc=outlet:${o.id}`} hint={t('stock.wh.itemsInStock', { count: data.k.items })} />
          : <StatTile label={t('purchasing.stockAtOutlet')} value={t('purchasing.itemsN', { n: data.k.items })} icon="box" />}
        <StatTile label={t('purchasing.openMaterialOrders')} value={data.f.open_orders} icon="cart" href={`/orders?outlet=${o.id}`} hint={data.f.on_way ? t('purchasing.onWayN', { n: data.f.on_way }) : undefined} />
        <StatTile label={t('dash.salesToday')} value={inr(data.sale.today)} icon="chef" href={`/sales?outlet=${o.id}`} hint={t('dash.thisMonth', { amount: inr(data.sale.month) })} />
        <StatTile label={t('purchasing.outstandingHo')} value={inr(data.dues.outstanding)} icon="wallet" tone={data.dues.overdue > 0 ? 'red' : 'brand'} href={`/dues?outlet=${o.id}`}
          hint={data.dues.overdue > 0 ? t('purchasing.amountOverdue', { amount: inr(data.dues.overdue) }) : data.dues.creditLimit != null ? t('purchasing.limitN', { amount: inr(data.dues.creditLimit) }) : undefined} />
      </div>

      {can(ctx.permissions, 'inventory.reorder') && (
        <Link href={`/outlets/${o.id}/reorder`} className="flex min-h-12 items-center gap-3 rounded-2xl border border-line bg-white px-4 py-3 font-semibold text-brand-800 shadow-card hover:border-brand-300">
          <span className="min-w-[10rem] flex-1">{t('purchasing.reorderLevels')}<span className="block text-sm font-normal text-muted">{t('purchasing.reorderHint')}</span></span>
          <span aria-hidden="true" className="text-stone-400">›</span>
        </Link>
      )}

      {manage ? (
        <ActionForm action={saveOutletAction} sections={outletSections({ ...data.opts, owners }, t)} submitLabel={t('stock.wh.saveChanges')} hidden={{ id: o.id }}
          values={{ name: o.name, code: o.code, brandId: o.brand_id, outletType: o.outlet_type, ownership: o.ownership, franchiseOwnerId: o.franchise_owner_id,
            supplyWarehouseId: o.supply_warehouse_id, paymentTermsDays: o.payment_terms_days, creditLimit: o.credit_limit, openedOn: o.opened_on ? new Date(o.opened_on).toISOString().slice(0, 10) : '', phone: o.phone,
            status: o.status, address: o.address, locality: o.locality, city: o.city, state: o.state, pincode: o.pincode, gstin: o.gstin }} />
      ) : (
        <Card>
          <h2 className="mb-2 text-lg font-semibold">{t('stock.wh.address')}</h2>
          <p>{[o.address, o.locality, o.city, o.state, o.pincode].filter(Boolean).join(', ') || '—'}</p>
          {o.gstin && <p className="mt-1 text-muted">GSTIN {o.gstin}</p>}
        </Card>
      )}

      <Card>
        <h2 className="mb-3 text-xl font-semibold">{t('stock.wh.documents')}</h2>
        <Documents action={uploadDocumentAction.bind(null, 'outlet', o.id)} docs={data.docs} canUpload={manage}
          labels={['Franchise agreement', 'FSSAI licence', 'Municipal permit', 'Outlet photo', 'Other']} />
      </Card>
    </div>
  );
}
