import Link from 'next/link';
import { Card, PageHeader } from '@/components/ui';
import { getT } from '@/lib/i18n/server';
import { requirePlatformAdmin } from '@/lib/session';
import { PlanForm } from '../plan-form';

export default async function NewPlanPage() {
  await requirePlatformAdmin();
  const t = await getT();
  return (
    <div className="space-y-4">
      <Link href="/platform/plans" className="font-semibold text-brand-700 underline">{t('platform.allPlans')}</Link>
      <PageHeader title={t('platform.newPlan')} />
      <Card><PlanForm /></Card>
    </div>
  );
}
