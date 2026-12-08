import Link from 'next/link';
import { saveVendorAction } from '@/app/actions/master';
import { ActionForm } from '@/components/action-form';
import { PageHeader } from '@/components/ui';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';
import { vendorSections } from '../fields';

export default async function NewVendorPage() {
  await requireTenant('vendors.manage', 'vendors');
  const t = await getT();
  return (
    <div className="w-full space-y-4">
      <Link href="/vendors" className="font-semibold text-brand-700 underline">← {t('master.vendors.all')}</Link>
      <PageHeader title={t('master.vendors.addTitle')} subtitle={t('master.vendors.idAuto')} />
      <ActionForm action={saveVendorAction} sections={vendorSections(t)} submitLabel={t('master.vendors.save')}
        values={{ status: 'active', paymentTermsDays: '0', state: 'Gujarat' }} />
    </div>
  );
}
