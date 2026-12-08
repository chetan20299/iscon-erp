import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import { stockInAction } from '@/app/actions/inventory';
import { MovementForm } from '@/components/stock-forms';
import { Alert, BackLink, EmptyState, PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { myLocations, screenCatalog } from '@/lib/inventory';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('stock.in.title') };
}

export default async function StockInPage({ searchParams }: { searchParams: Promise<{ opening?: string; loc?: string }> }) {
  const ctx = await requireTenant('inventory.move');
  const sp = await searchParams;
  const opening = sp.opening === '1';
  const t = await getT();
  const [poA, poB] = t('stock.in.poHint').split('{link}');
  const [opA, opB] = t('stock.in.openingHint').split('{link}');
  const d = await withTenant(ctx, async (tx) => ({ locs: await myLocations(tx, ctx), cat: await screenCatalog(tx, ctx) }));
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader back={<BackLink href="/stock">{t('nav:/stock')}</BackLink>} title={t(opening ? 'stock.opening.title' : 'stock.in.title')} icon="stockIn"
        subtitle={t(opening ? 'stock.opening.subtitle' : 'stock.in.subtitle')} />
      {!opening && <div className="mb-4"><Alert tone="blue">{poA}<a className="font-semibold underline" href="/purchases?tab=orders&status=open">{t('stock.in.purchases')}</a>{poB} {opA}<a className="font-semibold underline" href="/stock/in?opening=1">{t('stock.opening.title')}</a>{opB}</Alert></div>}
      {!d.locs.length ? <EmptyState icon="store" title={t('stock.noLocation')}>{t('stock.askAssign')}</EmptyState>
        : !d.cat.length ? <EmptyState icon="tag" title={t('stock.noItems')}>{t('stock.addItemsFirst')}</EmptyState>
        : <MovementForm action={stockInAction} kind="in" idemKey={randomUUID()} locations={d.locs} catalog={d.cat} balances={{}} opening={opening}
            defaultLocation={sp.loc} submitLabel={t(opening ? 'stock.opening.save' : 'stock.in.save')} />}
    </div>
  );
}
