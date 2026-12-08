import type { Metadata } from 'next';
import { randomUUID } from 'node:crypto';
import { createRequestAction } from '@/app/actions/purchasing';
import { PurchaseDocForm } from '@/components/purchase-forms';
import { Alert, BackLink, EmptyState, PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { myLocations, stockCatalog } from '@/lib/inventory';
import { isUuid } from '@/lib/paging';
import { vendorParties, vendorPrices, warehouseParties } from '@/lib/purchasing';
import { warehouseSuggestion } from '@/lib/reorder';
import { requireTenant } from '@/lib/session';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('purchasing.newRequest') };
}

// ?suggest=<warehouse id> (from Stock → Low stock): pre-filled with what the warehouse is short of. Nothing is saved until sent.
export default async function NewRequestPage({ searchParams }: { searchParams: Promise<{ suggest?: string }> }) {
  const ctx = await requireTenant('purchase.request', 'purchases');
  const { suggest } = await searchParams;
  const t = await getT();
  const d = await withTenant(ctx, async (tx) => {
    const wids = (await myLocations(tx, ctx)).filter((l) => l.type === 'warehouse').map((l) => l.id);
    const catalog = await stockCatalog(tx);
    const suggested = isUuid(suggest) && wids.includes(suggest) ? suggest : null;
    return { catalog, vendors: await vendorParties(tx), warehouses: await warehouseParties(tx, wids), prices: await vendorPrices(tx),
      suggested, initial: suggested ? await warehouseSuggestion(tx, suggested, catalog, t) : [] };
  });
  return (
    <div className="w-full">
      <PageHeader back={<BackLink href="/purchases?tab=requests">{t('nav:/purchases')}</BackLink>} title={t('purchasing.request')} icon="list" subtitle={t('purchasing.requestSub')} />
      {d.warehouses.length === 0
        ? <EmptyState icon="warehouse" title={t('purchasing.noWarehouse')}>{t('purchasing.askHo')}</EmptyState>
        : (
          <>
            {d.suggested && <div className="mb-4"><Alert tone={d.initial.length ? 'blue' : 'amber'} title={d.initial.length ? t('purchasing.suggestedLow') : t('purchasing.nothingSuggest')}>
              {d.initial.length ? t('purchasing.suggestBody') : t('purchasing.nothingBelow')}
            </Alert></div>}
            <PurchaseDocForm action={createRequestAction} mode="request" idemKey={randomUUID()} catalog={d.catalog} vendors={d.vendors} warehouses={d.warehouses} prices={d.prices} submitLabel={t('purchasing.sendApproval')}
              initial={d.initial} defaults={d.suggested ? { warehouseId: d.suggested } : {}} />
          </>
        )}
    </div>
  );
}
