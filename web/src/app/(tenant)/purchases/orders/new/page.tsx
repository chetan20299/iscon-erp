import type { Metadata } from 'next';
import { randomUUID } from 'node:crypto';
import { createOrderAction } from '@/app/actions/purchasing';
import { PurchaseDocForm, type InitialLine } from '@/components/purchase-forms';
import { Alert, BackLink, EmptyState, PageHeader, inr } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { myLocations, stockCatalog } from '@/lib/inventory';
import { purchaseSettings, taxMap, vendorParties, vendorPrices, warehouseParties } from '@/lib/purchasing';
import { PURCHASING } from '@/lib/permissions';
import { requireTenant } from '@/lib/session';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('purchasing.newOrder') };
}

export default async function NewOrderPage({ searchParams }: { searchParams: Promise<{ request?: string; vendor?: string }> }) {
  const ctx = await requireTenant(PURCHASING, 'purchases');
  const sp = await searchParams;
  const t = await getT();
  const d = await withTenant(ctx, async (tx) => {
    const wids = (await myLocations(tx, ctx)).filter((l) => l.type === 'warehouse').map((l) => l.id);
    const [catalog, vendors, warehouses, prices, settings] = [await stockCatalog(tx), await vendorParties(tx), await warehouseParties(tx, wids), await vendorPrices(tx), await purchaseSettings(tx)];
    let request: { id: string; number: string; warehouse_id: string; status: string } | undefined;
    let lines: { product_id: string; unit_id: string; qty: string; vendor_id: string | null; est_rate: string | null }[] = [];
    if (sp.request && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sp.request)) {
      [request] = await tx<{ id: string; number: string; warehouse_id: string; status: string }[]>`SELECT id, number, warehouse_id, status FROM purchase_requests WHERE id = ${sp.request}`;
      if (request) lines = await tx`SELECT product_id, unit_id, qty, vendor_id, est_rate FROM purchase_request_lines WHERE request_id = ${request.id}` as never;
    }
    return { catalog, vendors, warehouses, prices, settings, request, lines };
  });
  const { request } = d;
  // Default vendor: the one suggested most often on the request.
  const counts = new Map<string, number>();
  for (const l of d.lines) if (l.vendor_id) counts.set(l.vendor_id, (counts.get(l.vendor_id) ?? 0) + 1);
  const vendorId = sp.vendor ?? [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
  const initial: InitialLine[] = d.lines.filter((l) => !vendorId || !l.vendor_id || l.vendor_id === vendorId).map((l) => {
    const p = d.catalog.find((c) => c.id === l.product_id)!;
    const u = p.units.find((x) => x.id === l.unit_id) ?? p.units[0];
    const price = d.prices.find((x) => x.vendorId === vendorId && x.productId === p.id && x.unitId === u.id)?.price ?? Number(l.est_rate ?? p.defaultCost * u.factor);
    return { productId: p.id, unitId: u.id, description: p.name, qty: String(Number(l.qty)), rate: String(Number(price.toFixed(2))), gstRate: String(p.gstRate) };
  });
  const skipped = d.lines.length - initial.length;
  const notReady = request && !['approved', 'ordered'].includes(request.status);
  return (
    <div className="w-full">
      <PageHeader back={<BackLink href={request ? `/purchases/requests/${request.id}` : '/purchases'}>{request ? request.number : t('nav:/purchases')}</BackLink>} title={t('purchasing.order')} icon="cart" subtitle={request ? t('purchasing.fromRequest', { no: request.number }) : t('purchasing.orderSub')} />
      {notReady && <Alert title={t('purchasing.notApproved')}>{t('purchasing.onlyApproved')}</Alert>}
      {skipped > 0 && <div className="mb-4"><Alert tone="blue">{skipped === 1 ? t('purchasing.skippedOne') : t('purchasing.skippedN', { n: skipped })}</Alert></div>}
      {d.warehouses.length === 0 ? <EmptyState icon="warehouse" title={t('purchasing.noWarehouse')}>{t('purchasing.askHo')}</EmptyState> : !notReady && (
        <PurchaseDocForm action={createOrderAction} mode="order" idemKey={randomUUID()} catalog={d.catalog} vendors={d.vendors} warehouses={d.warehouses}
          prices={d.prices} initial={initial} inclusive={d.settings.gst_price_mode === 'inclusive'} taxTypeOf={taxMap(d.vendors, d.warehouses)} submitLabel={request ? t('purchasing.createOrderBtn') : t('purchasing.sendApproval')}
          defaults={{ vendorId, warehouseId: request?.warehouse_id ?? '', requestId: request?.id ?? '',
            approvalNote: `${t('purchasing.twoApprovers', { amount: inr(d.settings.po_second_approval_above) })}${request ? ` ${t('purchasing.approvedOnce')}` : ''}` }} />
      )}
    </div>
  );
}
