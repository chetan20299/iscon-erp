import type { Metadata } from 'next';
import { randomUUID } from 'node:crypto';
import { recordSalesAction } from '@/app/actions/sales';
import { SalesForm } from '@/components/sales-forms';
import { BackLink, EmptyState, PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n/server';
import { myLocations } from '@/lib/inventory';
import { gstInclusiveNow } from '@/lib/purchasing';
import { istToday, menu } from '@/lib/sales';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('sales.enterSales') };
}

export default async function NewSalesPage({ searchParams }: { searchParams: Promise<{ outlet?: string }> }) {
  const ctx = await requireTenant('sales.record');
  const t = await getT();
  const sp = await searchParams;
  const today = istToday();
  const d = await withTenant(ctx, async (tx) => {
    const outlets = (await myLocations(tx, ctx)).filter((l) => l.type === 'outlet').map((l) => ({ id: l.id, name: l.name }));
    const recent = await tx<{ outlet_id: string; business_date: Date; number: string }[]>`
      SELECT outlet_id, business_date, number FROM sales_entries
      WHERE status = 'posted' AND business_date >= ${today}::date - 7 AND outlet_id = ANY(${outlets.map((o) => o.id)}::uuid[])`;
    const entered: Record<string, string[]> = {};
    for (const r of recent) (entered[`${r.outlet_id}|${r.business_date.toISOString().slice(0, 10)}`] ??= []).push(r.number);
    const items = (await menu(tx)).map((m) => ({ id: m.id, name: m.name, unit: m.unit, price: Number(m.price), gstRate: Number(m.gst_rate), hasRecipe: !!m.recipe_id }));
    return { outlets, entered, items, inclusive: await gstInclusiveNow(tx, 'sales') };
  });
  return (
    <div className="w-full">
      <PageHeader back={<BackLink href="/sales">{t('sales.title')}</BackLink>} title={t('sales.enterSales')} icon="chef" subtitle={t('sales.subtitleNew')} />
      {!d.outlets.length ? <EmptyState icon="store" title={t('sales.noOutlet')}>{t('sales.noOutletBody')}</EmptyState>
        : !d.items.length ? <EmptyState icon="tag" title={t('sales.noMenu')}>{t('sales.noMenuBody')}</EmptyState>
        : <SalesForm action={recordSalesAction} idemKey={randomUUID()} outlets={d.outlets} outletId={sp.outlet} menu={d.items} today={today} entered={d.entered} inclusive={d.inclusive} />}
    </div>
  );
}
