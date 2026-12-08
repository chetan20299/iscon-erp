import Link from 'next/link';
import { saveWarehouseAction } from '@/app/actions/master';
import { ActionForm } from '@/components/action-form';
import { PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';
import { locationOptions, warehouseSections } from '../fields';

export default async function NewWarehousePage() {
  const ctx = await requireTenant('warehouses.manage');
  const o = await withTenant(ctx, locationOptions);
  const t = await getT();
  return (
    <div className="w-full space-y-4">
      <Link href="/warehouses" className="font-semibold text-brand-700 underline">{t('stock.wh.all')}</Link>
      <PageHeader title={t('stock.wh.addTitle')} />
      <ActionForm action={saveWarehouseAction} sections={warehouseSections(o, t)} submitLabel={t('stock.wh.saveNew')} values={{ status: 'active', state: 'Gujarat' }} />
    </div>
  );
}
