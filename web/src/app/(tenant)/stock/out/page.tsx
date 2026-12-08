import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import { stockOutAction } from '@/app/actions/inventory';
import { Tabs } from '@/components/list';
import { MovementForm } from '@/components/stock-forms';
import { BackLink, EmptyState, PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { ISSUE_REASONS, WASTAGE_REASONS, balanceMap, myLocations, screenCatalog } from '@/lib/inventory';
import { can } from '@/lib/permissions';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('stock.out.title') };
}

export default async function StockOutPage({ searchParams }: { searchParams: Promise<{ kind?: string; loc?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTenant();
  const t = await getT();
  const canIssue = can(ctx.permissions, 'inventory.move');
  const canWaste = can(ctx.permissions, 'inventory.wastage') || can(ctx.permissions, 'inventory.adjust');
  const kind = sp.kind === 'issue' && canIssue ? 'issue' : 'wastage';
  if (!(kind === 'issue' ? canIssue : canWaste)) {
    return <EmptyState icon="shield" title={t('stock.out.notAllowed')}>{t('stock.out.noPermission')}</EmptyState>;
  }
  const d = await withTenant(ctx, async (tx) => {
    const locs = await myLocations(tx, ctx);
    return { locs, cat: await screenCatalog(tx, ctx), bal: await balanceMap(tx, locs) };
  });
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader back={<BackLink href="/stock">{t('nav:/stock')}</BackLink>} title={t(kind === 'issue' ? 'stock.out.usedTitle' : 'stock.out.wastageTitle')} icon={kind === 'issue' ? 'stockOut' : 'trash'}
        subtitle={t(kind === 'issue' ? 'stock.out.usedSubtitle' : 'stock.out.wastageSubtitle')} />
      {canIssue && canWaste && <Tabs active={`/stock/out?kind=${kind}`} tabs={[{ href: '/stock/out?kind=wastage', label: t('movement.wastage') }, { href: '/stock/out?kind=issue', label: t('movement.issue') }]} />}
      {!d.locs.length ? <EmptyState icon="store" title={t('stock.noLocation')}>{t('stock.askAssign')}</EmptyState> : (
        <MovementForm key={kind} action={stockOutAction} kind="out" idemKey={randomUUID()} locations={d.locs} catalog={d.cat} balances={d.bal}
          reasons={kind === 'issue' ? ISSUE_REASONS : WASTAGE_REASONS} defaultLocation={sp.loc} submitLabel={t(kind === 'issue' ? 'stock.out.saveUsed' : 'stock.out.saveWastage')}
          extra={{ kind }} />
      )}
    </div>
  );
}
