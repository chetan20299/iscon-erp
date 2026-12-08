import Link from 'next/link';
import { saveProductAction } from '@/app/actions/master';
import { ActionForm } from '@/components/action-form';
import { PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';
import { productFormOptions } from '../data';
import { productSections } from '../fields';

export default async function NewProductPage({ searchParams }: { searchParams: Promise<{ type?: string }> }) {
  const ctx = await requireTenant('products.manage');
  const o = await withTenant(ctx, productFormOptions);
  const { type = '' } = await searchParams;
  const t = await getT();
  const pcs = o.units.find((u) => u.code === 'pcs')?.id ?? '';
  return (
    <div className="w-full space-y-4">
      <Link href="/products" className="font-semibold text-brand-700 underline">← {t('master.products.all')}</Link>
      <PageHeader title={t('master.products.addTitle')} />
      <ActionForm action={saveProductAction} sections={productSections(o, t)} units={o.units} submitLabel={t('master.products.save')}
        values={{ productType: type, stockUnitId: pcs, purchaseUnitId: pcs, consumptionUnitId: pcs, purchasePrice: '0', minStock: '0',
          reorderLevel: '0', gstRate: '5', isOrderable: true, status: 'active', brandId: o.brands[0]?.value }} />
    </div>
  );
}
