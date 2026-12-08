import type { Metadata } from 'next';
import { saveBrandAction } from '@/app/actions/master';
import { ActionForm, type Section } from '@/components/action-form';
import { Badge, Card, PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import type { T } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';
import { hasFeature } from '@/lib/plans';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('nav:/brands') };
}

const INDUSTRIES = ['food_cart', 'qsr', 'restaurant', 'retail', 'services', 'other'] as const;
const sections = (title: string, t: T): Section[] => [{ title, fields: [
  { name: 'name', label: t('auth.brandName'), required: true },
  { name: 'code', label: t('master.f.shortCode'), required: true, uppercase: true, hint: t('master.b.codeHint') },
  { name: 'industry', label: t('auth.businessType'), type: 'select', options: INDUSTRIES.map((v) => ({ value: v, label: t(`auth.industry.${v}`) })) },
  { name: 'status', label: t('common.status'), type: 'select', options: [{ value: 'active', label: t('master.status.active') }, { value: 'inactive', label: t('master.status.inactive') }] },
] }];

export default async function BrandsPage() {
  const ctx = await requireTenant('settings.manage');
  const brands = await withTenant(ctx, (tx) => tx`
    SELECT b.*, (SELECT count(*)::int FROM outlets o WHERE o.brand_id = b.id AND o.status <> 'closed') AS outlets
    FROM brands b ORDER BY b.created_at`);
  const multi = hasFeature(ctx.subscription?.features, 'multi_brand');
  const t = await getT();
  return (
    <div className="w-full space-y-4">
      <PageHeader title={t('nav:/brands')} subtitle={t(multi ? 'master.b.subtitleMulti' : 'master.b.subtitleOne')} />
      {brands.map((b) => (
        <Card key={b.id}>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-muted">{b.outlets === 1 ? t('master.b.outletsOne') : t('master.b.outlets', { count: b.outlets })}</p>
            <Badge tone={b.status === 'active' ? 'green' : 'gray'}>{t(b.status === 'active' ? 'master.status.active' : 'master.status.inactive')}</Badge>
          </div>
          <ActionForm action={saveBrandAction} sections={sections(b.name, t)} hidden={{ id: b.id }} submitLabel={t('master.b.save')}
            values={{ name: b.name, code: b.code, industry: b.industry, status: b.status }} />
        </Card>
      ))}
      {multi && <ActionForm action={saveBrandAction} sections={sections(t('master.b.addTitle'), t)} submitLabel={t('master.b.add')} values={{ industry: 'food_cart', status: 'active' }} />}
    </div>
  );
}
