import type { Metadata } from 'next';
import { randomUUID } from 'node:crypto';
import { notFound } from 'next/navigation';
import { receiveAction } from '@/app/actions/purchasing';
import { ReceiveForm } from '@/components/purchase-forms';
import { Alert, BackLink, PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { myLocations } from '@/lib/inventory';
import { REJECT_REASONS, poLabel } from '@/lib/purchasing';
import { requireTenant } from '@/lib/session';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('purchasing.receiveGoods') };
}

export default async function ReceivePage({ searchParams }: { searchParams: Promise<{ order?: string }> }) {
  const ctx = await requireTenant('purchase.receive', 'purchases');
  const { order } = await searchParams;
  if (!order || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(order)) notFound();
  const d = await withTenant(ctx, async (tx) => {
    const [o] = await tx`SELECT o.id, o.number, o.status, o.warehouse_id, v.name AS vendor, w.name AS warehouse FROM purchase_orders o
      JOIN vendors v ON v.id = o.vendor_id JOIN warehouses w ON w.id = o.warehouse_id WHERE o.id = ${order}`;
    if (!o) return null;
    const mine = (await myLocations(tx, ctx)).some((l) => l.type === 'warehouse' && l.id === o.warehouse_id);
    const rows = await tx`SELECT l.id, p.name, p.sku, un.name AS unit, l.qty, p.track_batches, p.track_expiry,
        l.qty - l.cancelled_qty - coalesce((SELECT sum(g.accepted_qty) FROM goods_receipt_lines g WHERE g.order_line_id = l.id), 0) AS open
      FROM purchase_order_lines l JOIN products p ON p.id = l.product_id JOIN units un ON un.id = l.unit_id WHERE l.order_id = ${o.id} ORDER BY l.line_no`;
    return { o, mine, rows };
  });
  if (!d) notFound();
  const t = await getT();
  const open = d.rows.filter((r) => Number(r.open) > 0);
  const can = ['approved', 'sent', 'partly_received'].includes(d.o.status);
  return (
    <div className="w-full">
      <PageHeader back={<BackLink href={`/purchases/orders/${d.o.id}`}>{d.o.number}</BackLink>} title={t('purchasing.receiveGoods')} icon="truck" subtitle={`${d.o.number} · ${d.o.vendor} → ${d.o.warehouse}`} />
      {!d.mine ? <Alert title={t('purchasing.notYourWh')}>{t('purchasing.notAssigned', { name: d.o.warehouse })}</Alert>
        : !can || !open.length ? <Alert tone="blue" title={t('purchasing.nothingToReceive')}>{t('purchasing.noOpenQty', { status: poLabel(t, d.o.status) })}</Alert>
        : <>
            <div className="mb-4"><Alert tone="blue">{t('purchasing.countBody', { name: d.o.warehouse })}</Alert></div>
            <ReceiveForm action={receiveAction} idemKey={randomUUID()} orderId={d.o.id} rejectReasons={REJECT_REASONS}
              rows={open.map((r) => ({ orderLineId: r.id, name: r.name, sku: r.sku, unit: r.unit, ordered: Number(r.qty), open: Number(r.open), trackBatches: r.track_batches, trackExpiry: r.track_expiry }))} />
          </>}
    </div>
  );
}
