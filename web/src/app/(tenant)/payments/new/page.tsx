import type { Metadata } from 'next';
import { randomUUID } from 'node:crypto';
import { recordPaymentAction } from '@/app/actions/payments';
import { PaymentForm } from '@/components/purchase-forms';
import { Alert, BackLink, PageHeader, inr } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { can } from '@/lib/permissions';
import { methodsT, openBills, purchaseSettings, vendorParties } from '@/lib/purchasing';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('purchasing.recordPayment') };
}

export default async function NewPaymentPage({ searchParams }: { searchParams: Promise<{ vendor?: string; bill?: string }> }) {
  const ctx = await requireTenant('payments.record', 'payments');
  const sp = await searchParams;
  const t = await getT();
  const vendorId = sp.vendor && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sp.vendor) ? sp.vendor : undefined;
  const d = await withTenant(ctx, async (tx) => {
    const vendors = await vendorParties(tx);
    const bills = vendorId ? await openBills(tx, vendorId) : [];
    const [{ advance }] = vendorId ? await tx`SELECT coalesce(sum(unallocated), 0) AS advance FROM vendor_payment_balances WHERE vendor_id = ${vendorId}` : [{ advance: 0 }];
    return { vendors, bills, advance: Number(advance), settings: await purchaseSettings(tx) };
  });
  return (
    <div className="w-full">
      <PageHeader back={<BackLink href="/payments">{t('nav:/payments')}</BackLink>} title={t('purchasing.recordPayment')} icon="wallet" subtitle={t('purchasing.recordSub')} />
      {!can(ctx.permissions, 'payments.approve') && <div className="mb-4"><Alert tone="blue">{t('purchasing.payAbove', { amount: inr(d.settings.payment_approval_above) })}</Alert></div>}
      <PaymentForm action={recordPaymentAction} idemKey={randomUUID()} vendors={d.vendors} vendorId={vendorId} bills={d.bills} methods={methodsT(t)}
        preselect={sp.bill && d.bills.some((b) => b.id === sp.bill) ? sp.bill : undefined} advance={d.advance} />
    </div>
  );
}
