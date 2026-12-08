import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { Card, PageHeader } from '@/components/ui';
import { withPlatform } from '@/lib/db';
import { getT } from '@/lib/i18n/server';
import { requirePlatformAdmin } from '@/lib/session';
import { PlanForm } from '../plan-form';

export default async function EditPlanPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }>;
}) {
  const admin = await requirePlatformAdmin();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const [plan] = await withPlatform(admin.user.id, (tx) => tx`SELECT * FROM subscription_plans WHERE id = ${id}`);
  if (!plan) notFound();
  const t = await getT();
  return (
    <div className="space-y-4">
      <Link href="/platform/plans" className="font-semibold text-brand-700 underline">{t('platform.allPlans')}</Link>
      <PageHeader title={plan.name} subtitle={t('platform.planEditSub')} />
      <Card><PlanForm key={String(plan.updated_at)} saved={!!(await searchParams).saved} plan={plan as never} /></Card>
    </div>
  );
}
