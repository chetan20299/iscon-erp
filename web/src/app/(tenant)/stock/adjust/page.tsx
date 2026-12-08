import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import { adjustAction } from '@/app/actions/inventory';
import { MovementForm } from '@/components/stock-forms';
import { Alert, BackLink, EmptyState, PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { ADJUST_REASONS, balanceMap, myLocations, screenCatalog } from '@/lib/inventory';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('stock.adjust.title') };
}

export default async function AdjustPage({ searchParams }: { searchParams: Promise<{ loc?: string }> }) {
  const ctx = await requireTenant('inventory.adjust');
  const sp = await searchParams;
  const t = await getT();
  const [hintA, hintB] = t('stock.adjust.countHint').split('{link}');
  const d = await withTenant(ctx, async (tx) => {
    const locs = await myLocations(tx, ctx);
    return { locs, cat: await screenCatalog(tx, ctx), bal: await balanceMap(tx, locs) };
  });
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader back={<BackLink href="/stock">{t('nav:/stock')}</BackLink>} title={t('stock.adjust.title')} icon="adjust" subtitle={t('stock.adjust.subtitle')} />
      <div className="mb-4"><Alert tone="amber">{hintA}<a href="/stock/count" className="font-semibold underline">{t('stock.count.title')}</a>{hintB}</Alert></div>
      {d.locs.length === 0 ? <EmptyState icon="store" title={t('stock.noLocation')} /> : (
        <MovementForm action={adjustAction} kind="adjust" idemKey={randomUUID()} locations={d.locs} catalog={d.cat} balances={d.bal}
          reasons={ADJUST_REASONS} defaultLocation={sp.loc} submitLabel={t('stock.adjust.save')} />
      )}
    </div>
  );
}
