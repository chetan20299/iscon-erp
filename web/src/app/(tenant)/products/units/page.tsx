import type { Metadata } from 'next';
import { saveUnitAction } from '@/app/actions/master';
import { ActionForm } from '@/components/action-form';
import { ResponsiveList, Tabs } from '@/components/list';
import { Badge, PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { can } from '@/lib/permissions';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';
import { fmtQty } from '@/lib/units';
import { productTabs } from '../fields';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('master.tab.units') };
}
const BASE: Record<string, string> = { mass: 'g', volume: 'ml', count: 'pcs', pack: '' };

export default async function UnitsPage() {
  const ctx = await requireTenant('products.view');
  const t = await getT();
  const rows = await withTenant(ctx, (tx) => tx`SELECT id, code, name, dimension, factor_to_base, is_system FROM units ORDER BY dimension, factor_to_base DESC, name`);
  return (
    <>
      <PageHeader title={t('master.tab.units')} subtitle={t('master.units.subtitle')} />
      <Tabs tabs={productTabs(t)} active="/products/units" />
      <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
        <ResponsiveList rows={rows} empty={t('master.units.empty')}
          columns={[
            { label: t('master.col.unit'), primary: true, cell: (r) => `${r.name} (${r.code})` },
            { label: t('master.col.kind'), cell: (r) => t.dyn(`master.dim.${r.dimension}`, r.dimension) },
            { label: t('master.l.size'), cell: (r) => r.dimension === 'pack' ? t('master.units.perProduct') : `${fmtQty(r.factor_to_base)} ${BASE[r.dimension]}` },
            { label: t('master.f.type'), badge: true, cell: (r) => r.is_system ? <Badge tone="blue">{t('master.units.standard')}</Badge> : <Badge>{t('master.units.custom')}</Badge> },
          ]} />
        {can(ctx.permissions, 'products.manage') && (
          <ActionForm action={saveUnitAction} submitLabel={t('master.units.add')} values={{ dimension: 'pack' }}
            sections={[{ title: t('master.units.new'), fields: [
              { name: 'name', label: t('common.name'), required: true, placeholder: t('master.units.namePh'), wide: true },
              { name: 'code', label: t('master.f.shortCode'), required: true, placeholder: t('master.units.codePh'), wide: true },
              { name: 'dimension', label: t('master.col.kind'), type: 'select', wide: true, options: [
                { value: 'pack', label: t('master.units.packOpt') }, { value: 'mass', label: t('master.dim.mass') },
                { value: 'volume', label: t('master.dim.volume') }, { value: 'count', label: t('master.dim.count') }] },
              { name: 'factorToBase', label: t('master.units.sizeField'), type: 'number', inputMode: 'decimal', step: 'any', min: 0, wide: true,
                showIf: { field: 'dimension', notIn: ['pack'] }, hint: t('master.units.sizeHint') },
            ] }]} />
        )}
      </div>
    </>
  );
}
