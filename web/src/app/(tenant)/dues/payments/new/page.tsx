import type { Metadata } from 'next';
import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { recordDuesPaymentAction } from '@/app/actions/franchise';
import { DuesPaymentForm } from '@/components/franchise-forms';
import { Alert, BackLink, EmptyState, PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { methodLabel, outletOptions } from '@/lib/franchise';
import { getT } from '@/lib/i18n/server';
import { myLocations } from '@/lib/inventory';
import { can } from '@/lib/permissions';
import { PAYMENT_METHODS } from '@/lib/purchasing';
import { outletScope } from '@/lib/scope';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('dues.pay.title') };
}

export default async function NewDuesPaymentPage({ searchParams }: { searchParams: Promise<{ outlet?: string }> }) {
  const ctx = await requireTenant(undefined, 'franchise_ordering');
  const office = can(ctx.permissions, 'payments.record');
  if (!office && !can(ctx.permissions, 'orders.place')) redirect('/no-access');
  const sp = await searchParams;
  const t = await getT();
  const methods = Object.fromEntries(Object.entries(PAYMENT_METHODS).map(([k, v]) => [k, methodLabel(t, k, v)]));
  const outlets = await withTenant(ctx, async (tx) => {
    // Accounts can record for any outlet in scope; a franchisee only for their own outlets (same rule as the action).
    const ids = office ? (await tx`SELECT o.id FROM outlets o WHERE o.status = 'active' AND ${outletScope(tx, ctx)}`).map((r) => r.id as string)
      : (await myLocations(tx, ctx)).filter((l) => l.type === 'outlet').map((l) => l.id);
    return outletOptions(tx, ids);
  });
  return (
    <div className="w-full">
      <PageHeader back={<BackLink href="/dues?tab=payments">{t('dues.back')}</BackLink>} title={office ? t('dues.pay.recordTitle') : t('dues.pay.reportTitle')} icon="wallet"
        subtitle={office ? t('dues.pay.recordSub') : t('dues.pay.reportSub')} />
      {!office && <div className="mb-4"><Alert tone="blue" title={t('dues.pay.checkedTitle')}>{t('dues.pay.checkedBody')}</Alert></div>}
      {!outlets.length ? <EmptyState icon="store" title={t('dues.pay.noOutlet')}>{t('dues.pay.noOutletBody')}</EmptyState>
        : <DuesPaymentForm action={recordDuesPaymentAction} idemKey={randomUUID()} outlets={outlets} outletId={sp.outlet} methods={methods} office={office} />}
    </div>
  );
}
