import type { Metadata } from 'next';
import { importSalesAction } from '@/app/actions/sales';
import { Tabs } from '@/components/list';
import { ImportForm } from '@/components/sales-forms';
import { Card, PageHeader, SectionTitle } from '@/components/ui';
import { getT } from '@/lib/i18n/server';
import { salesTabs } from '@/lib/sales';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('sales.importTitle') };
}

export default async function ImportSalesPage() {
  const ctx = await requireTenant('sales.import');
  const t = await getT();
  const tabs = salesTabs(ctx.permissions, ctx.subscription?.features, t);
  return (
    <div className="w-full space-y-4">
      <PageHeader title={t('sales.importTitle')} icon="list" subtitle={t('sales.importSubtitle')} />
      {tabs.length > 1 && <Tabs tabs={tabs} active="/sales/import" />}
      <ImportForm action={importSalesAction} />
      <Card>
        <SectionTitle>{t('sales.fileFormat')}</SectionTitle>
        <p className="mb-2 text-sm text-muted">{t('sales.formatIntro')}</p>
        {/* Column names stay English: they are the CSV headers. */}
        <ul className="mb-3 list-disc space-y-1 pl-5 text-sm [overflow-wrap:anywhere]">
          <li><strong>date</strong>: {t('sales.fmt.date')}</li>
          <li><strong>outlet</strong>: {t('sales.fmt.outlet')}</li>
          <li><strong>item</strong>: {t('sales.fmt.item')}</li>
          <li><strong>qty</strong>: {t('sales.fmt.qty')}</li>
          <li><strong>rate</strong> {t('sales.fmt.optional')}: {t('sales.fmt.rate')}</li>
          <li><strong>bill</strong> {t('sales.fmt.optional')}: {t('sales.fmt.bill')}</li>
        </ul>
        <pre className="scroll-x rounded-xl bg-stone-50 p-3 text-xs">{'date,outlet,item,qty,rate,bill\n06/12/2026,OUT-001,Panipuri (6 pcs),112,,\n06/12/2026,OUT-001,Sev Puri,38,60,'}</pre>
        <p className="mt-3 text-sm text-muted">{t('sales.formatNote')}</p>
      </Card>
    </div>
  );
}
