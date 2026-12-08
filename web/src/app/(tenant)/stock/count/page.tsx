import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import { countAction } from '@/app/actions/inventory';
import { CountForm } from '@/components/stock-forms';
import { BackLink, EmptyState, PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { myLocations, screenCatalog } from '@/lib/inventory';
import { can } from '@/lib/permissions';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('stock.count.title') };
}

export default async function CountPage({ searchParams }: { searchParams: Promise<{ location?: string }> }) {
  const ctx = await requireTenant('inventory.count');
  const sp = await searchParams;
  const t = await getT();
  const d = await withTenant(ctx, async (tx) => {
    const locs = await myLocations(tx, ctx);
    const loc = locs.find((l) => l.key === sp.location) ?? locs[0];
    if (!loc) return null;
    const cat = await screenCatalog(tx, ctx);
    const bal = await tx<{ product_id: string; qty: string }[]>`
      SELECT product_id, qty FROM stock_balances WHERE location_type = ${loc.type} AND location_id = ${loc.id}`;
    const qty = new Map(bal.map((b) => [b.product_id, Number(b.qty)]));
    // Items that are (or were) at this place first, then the rest.
    const rows = cat.map((c) => ({ id: c.id, name: c.name, sku: c.sku, stockUnit: c.stockUnit, expected: qty.get(c.id) ?? 0, units: c.units, here: qty.has(c.id) }))
      .sort((a, b) => Number(b.here) - Number(a.here) || a.name.localeCompare(b.name));
    return { locs, loc, rows };
  });
  // Head office and adjusters may see system quantities; counters count blind.
  const showExpected = can(ctx.permissions, 'inventory.adjust');
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader back={<BackLink href="/stock">{t('nav:/stock')}</BackLink>} title={t('stock.count.title')} icon="count" subtitle={t('stock.count.subtitle')} />
      {!d ? <EmptyState icon="store" title={t('stock.noLocation')}>{t('stock.askAssignOutlet')}</EmptyState> : (
        <CountForm key={d.loc.key} action={countAction} idemKey={randomUUID()} locations={d.locs} location={d.loc.key}
          rows={d.rows} showExpected={showExpected} draftKey={`${ctx.tenantId}:${ctx.userId}`} />
      )}
    </div>
  );
}
