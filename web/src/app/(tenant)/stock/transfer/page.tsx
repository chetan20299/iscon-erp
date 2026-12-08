import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import { transferAction } from '@/app/actions/inventory';
import { MovementForm } from '@/components/stock-forms';
import { Alert, BackLink, EmptyState, PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { allLocations, balanceMap, myLocations, screenCatalog } from '@/lib/inventory';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('stock.transfer.title') };
}

export default async function TransferPage({ searchParams }: { searchParams: Promise<{ loc?: string }> }) {
  const ctx = await requireTenant('inventory.move');
  const sp = await searchParams;
  const t = await getT();
  const d = await withTenant(ctx, async (tx) => {
    const locs = await myLocations(tx, ctx);
    return { locs, all: await allLocations(tx), cat: await screenCatalog(tx, ctx), bal: await balanceMap(tx, locs) };
  });
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader back={<BackLink href="/stock">{t('nav:/stock')}</BackLink>} title={t('stock.transfer.title')} icon="transfer" subtitle={t('stock.transfer.subtitle')} />
      <div className="mb-4"><Alert tone="blue">{t('stock.transfer.hint')}</Alert></div>
      {d.locs.length === 0 ? <EmptyState icon="store" title={t('stock.noLocation')}>{t('stock.askAssignWarehouse')}</EmptyState> : (
        <MovementForm action={transferAction} kind="transfer" idemKey={randomUUID()} locations={d.locs} destinations={d.all} catalog={d.cat} balances={d.bal}
          defaultLocation={sp.loc} submitLabel={t('stock.transfer.title')} />
      )}
    </div>
  );
}
