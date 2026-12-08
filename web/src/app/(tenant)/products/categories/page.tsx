import type { Metadata } from 'next';
import { saveCategoryAction } from '@/app/actions/master';
import { ActionForm } from '@/components/action-form';
import { ResponsiveList, Tabs } from '@/components/list';
import { Badge, PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { can } from '@/lib/permissions';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';
import { productTabs } from '../fields';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('master.cat.meta') };
}

export default async function CategoriesPage() {
  const ctx = await requireTenant('products.view');
  const t = await getT();
  const { rows, brands } = await withTenant(ctx, async (tx) => ({
    rows: await tx`
      SELECT c.id, c.name, c.status, b.name AS brand,
             (SELECT count(*) FROM products p WHERE p.category_id = c.id AND p.status = 'active')::int AS products
      FROM product_categories c JOIN brands b ON b.id = c.brand_id ORDER BY c.status, c.name`,
    brands: await tx`SELECT id, name FROM brands WHERE status = 'active' ORDER BY name`,
  }));
  return (
    <>
      <PageHeader title={t('master.tab.categories')} subtitle={t('master.cat.subtitle')} />
      <Tabs tabs={productTabs(t)} active="/products/categories" />
      <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
        <ResponsiveList rows={rows} empty={t('master.cat.empty')}
          columns={[
            { label: t('master.f.category'), primary: true, cell: (r) => r.name },
            { label: t('master.f.brand'), cell: (r) => r.brand },
            { label: t('master.col.activeProducts'), align: 'right', cell: (r) => r.products },
            { label: t('common.status'), badge: true, cell: (r) => <Badge tone={r.status === 'active' ? 'green' : 'gray'}>{t(r.status === 'active' ? 'master.status.active' : 'master.status.inactive')}</Badge> },
          ]} />
        {can(ctx.permissions, 'products.manage') && (
          <ActionForm action={saveCategoryAction} submitLabel={t('master.cat.add')} values={{ brandId: brands[0]?.id }}
            sections={[{ title: t('master.cat.new'), fields: [
              { name: 'name', label: t('common.name'), required: true, wide: true },
              ...(brands.length > 1 ? [{ name: 'brandId', label: t('master.f.brand'), type: 'select' as const, wide: true, options: brands.map((b) => ({ value: b.id, label: b.name })) }] : []),
            ] }]} />
        )}
      </div>
    </>
  );
}
