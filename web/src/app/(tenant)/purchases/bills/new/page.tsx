import type { Metadata } from 'next';
import { randomUUID } from 'node:crypto';
import { createBillAction } from '@/app/actions/purchasing';
import { PurchaseDocForm, type InitialLine } from '@/components/purchase-forms';
import { Alert, BackLink, PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { stockCatalog } from '@/lib/inventory';
import { can, PURCHASING } from '@/lib/permissions';
import { gstInclusiveNow, vendorParties } from '@/lib/purchasing';
import { requireTenant } from '@/lib/session';
import { redirect } from 'next/navigation';
import { fmtQty } from '@/lib/units';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('purchasing.enterVendorBill') };
}

export default async function NewBillPage({ searchParams }: { searchParams: Promise<{ order?: string; vendor?: string }> }) {
  const ctx = await requireTenant(PURCHASING, 'purchases');
  if (!can(ctx.permissions, 'payments.record') && !can(ctx.permissions, 'purchase.approve')) redirect('/no-access');
  const sp = await searchParams;
  const t = await getT();
  const d = await withTenant(ctx, async (tx) => {
    const [catalog, vendors] = [await stockCatalog(tx), await vendorParties(tx)];
    let order: { id: string; number: string; vendor_id: string; tax_type: string; prices_include_gst: boolean } | undefined;
    let lines: InitialLine[] = [];
    let nothingReceived = false;
    if (sp.order && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sp.order)) {
      [order] = await tx<{ id: string; number: string; vendor_id: string; tax_type: string; prices_include_gst: boolean }[]>`SELECT id, number, vendor_id, tax_type, prices_include_gst FROM purchase_orders WHERE id = ${sp.order}`;
      if (order) {
        // Bill what was accepted and not billed yet (falls back to the open order quantity if nothing arrived yet).
        const rows = await tx<{ id: string; product_id: string; name: string; unit_id: string; unit: string; qty: string; rate: string; gst_rate: string; accepted: string; billed: string }[]>`
          SELECT l.id, l.product_id, p.name, l.unit_id, un.code AS unit, l.qty - l.cancelled_qty AS qty, l.rate, l.gst_rate,
                 coalesce((SELECT sum(g.accepted_qty) FROM goods_receipt_lines g WHERE g.order_line_id = l.id), 0) AS accepted,
                 coalesce((SELECT sum(il.qty) FROM purchase_invoice_lines il JOIN purchase_invoices i ON i.id = il.invoice_id WHERE il.order_line_id = l.id AND i.status <> 'cancelled'), 0) AS billed
          FROM purchase_order_lines l JOIN products p ON p.id = l.product_id JOIN units un ON un.id = l.unit_id WHERE l.order_id = ${order.id} ORDER BY l.line_no`;
        nothingReceived = rows.every((r) => Number(r.accepted) === 0);
        lines = rows.map((r) => {
          const base = nothingReceived ? Number(r.qty) : Number(r.accepted);
          const left = Math.max(0, base - Number(r.billed));
          return { orderLineId: r.id, productId: r.product_id, unitId: r.unit_id, description: r.name, qty: left ? String(left) : '', rate: String(Number(r.rate)), gstRate: String(Number(r.gst_rate)),
            hint: t('purchasing.receivedBilled', { rec: `${fmtQty(r.accepted)} ${r.unit}`, billed: fmtQty(r.billed) }) };
        }).filter((l) => Number(l.qty) > 0);
      }
    }
    // Same rule as the server: a bill against an order uses the order's GST mode.
    const inclusive = order ? order.prices_include_gst : await gstInclusiveNow(tx, 'purchase');
    return { catalog, vendors, order, lines, nothingReceived, inclusive };
  });
  return (
    <div className="w-full">
      <PageHeader back={<BackLink href={d.order ? `/purchases/orders/${d.order.id}` : '/purchases?tab=bills'}>{d.order?.number ?? t('nav:/purchases')}</BackLink>} title={t('purchasing.vendorBill')} icon="receipt" subtitle={d.order ? t('purchasing.againstN', { no: d.order.number }) : t('purchasing.billSub')} />
      <div className="mb-4 space-y-2">
        {d.order && d.nothingReceived && <Alert tone="amber" title={t('purchasing.nothingReceivedT')}>{t('purchasing.qtyFromOrder')}</Alert>}
        {d.order && !d.lines.length && <Alert tone="blue">{t('purchasing.allBilled')}</Alert>}
        <Alert tone="blue">{t('purchasing.sameBillNo')}</Alert>
      </div>
      <PurchaseDocForm action={createBillAction} mode="bill" idemKey={randomUUID()} catalog={d.catalog} vendors={d.vendors} warehouses={[]}
        initial={d.lines} inclusive={d.inclusive} submitLabel={t('purchasing.saveBill')}
        defaults={{ vendorId: d.order?.vendor_id ?? sp.vendor ?? '', orderId: d.order?.id ?? '', taxType: d.order?.tax_type ?? 'intra', lockVendor: d.order ? '1' : '' }} />
    </div>
  );
}
