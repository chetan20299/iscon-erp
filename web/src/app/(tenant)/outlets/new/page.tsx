import Link from 'next/link';
import { saveOutletAction } from '@/app/actions/master';
import { ActionForm } from '@/components/action-form';
import { PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';
import { locationOptions } from '../../warehouses/fields';
import { outletSections } from '../fields';

export default async function NewOutletPage({ searchParams }: { searchParams: Promise<{ owner?: string }> }) {
  const ctx = await requireTenant('outlets.manage');
  const o = await withTenant(ctx, locationOptions);
  const t = await getT();
  const owners = o.members.filter((m) => m.code === 'franchise_owner');
  return (
    <div className="w-full space-y-4">
      <Link href="/outlets" className="font-semibold text-brand-700 underline">← {t('master.o.all')}</Link>
      <PageHeader title={t('master.o.addTitle')} />
      <ActionForm action={saveOutletAction} sections={outletSections({ ...o, owners }, t)} submitLabel={t('master.o.save')}
        values={{ paymentTermsDays: '7', status: 'active', outletType: 'cart', ownership: 'franchise', state: 'Gujarat', brandId: o.brands[0]?.value,
          franchiseOwnerId: (await searchParams).owner, supplyWarehouseId: o.warehouses[0]?.value }} />
    </div>
  );
}
