import type { Metadata } from 'next';
import { randomUUID } from 'node:crypto';
import { placeOrderAction } from '@/app/actions/franchise';
import { OrderForm } from '@/components/franchise-forms';
import { Alert, BackLink, EmptyState, PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { orderCatalog, outletOptions } from '@/lib/franchise';
import { getT } from '@/lib/i18n/server';
import { myLocations } from '@/lib/inventory';
import { gstInclusiveNow } from '@/lib/purchasing';
import { outletSuggestion } from '@/lib/reorder';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('orders.place') };
}

// ?outlet=<id>&suggest=1 (from Stock → Low stock): the cart is pre-filled with what the outlet is short of. Nothing is saved until sent.
export default async function NewOrderPage({ searchParams }: { searchParams: Promise<{ outlet?: string; suggest?: string }> }) {
  const ctx = await requireTenant('orders.place', 'franchise_ordering');
  const sp = await searchParams;
  const t = await getT();
  const d = await withTenant(ctx, async (tx) => {
    const ids = (await myLocations(tx, ctx)).filter((l) => l.type === 'outlet').map((l) => l.id);
    const outlets = await outletOptions(tx, ids);
    const inclusive = await gstInclusiveNow(tx, 'franchise');
    const catalog = await orderCatalog(tx, inclusive);
    const suggest = sp.suggest === '1' && outlets.some((o) => o.id === sp.outlet) ? sp.outlet! : null;
    return { outlets, catalog, inclusive, suggest, initial: suggest ? await outletSuggestion(tx, suggest, catalog) : [] };
  });
  return (
    <div className="w-full">
      <PageHeader back={<BackLink href="/orders">{t('orders.title')}</BackLink>} title={t('orders.place')} icon="cart" subtitle={t('orders.new.subtitle')} />
      {!d.outlets.length ? <EmptyState icon="store" title={t('orders.new.noOutlet')}>{t('orders.new.noOutletBody')}</EmptyState>
        : !d.catalog.length ? <EmptyState icon="tag" title={t('orders.new.nothing')}>{t('orders.new.nothingBody')}</EmptyState>
        : (
          <>
            {d.suggest && <div className="mb-4"><Alert tone={d.initial.length ? 'blue' : 'amber'} title={d.initial.length ? t('orders.new.suggested') : t('orders.new.noSuggest')}>
              {d.initial.length ? t('orders.new.suggestedBody') : t('orders.new.noSuggestBody')}
            </Alert></div>}
            <OrderForm action={placeOrderAction} idemKey={randomUUID()} outlets={d.outlets} catalog={d.catalog} outletId={sp.outlet} inclusive={d.inclusive} initial={d.initial} />
          </>
        )}
    </div>
  );
}
