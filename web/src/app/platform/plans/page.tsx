import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge, LinkButton, PageHeader, inr } from '@/components/ui';
import { withPlatform } from '@/lib/db';
import { LIMITS } from '@/lib/plans';
import { getT } from '@/lib/i18n/server';
import { requirePlatformAdmin } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('nav:/platform/plans') };
}

export default async function PlansPage() {
  const admin = await requirePlatformAdmin();
  const plans = await withPlatform(admin.user.id, (tx) => tx`
    SELECT p.*, (SELECT count(*) FROM subscriptions s WHERE s.plan_id = p.id
                 AND s.status IN ('trialing','active','past_due','grace','suspended'))::int AS subscribers
    FROM subscription_plans p ORDER BY sort_order, name`);
  const t = await getT();
  return (
    <>
      <PageHeader title={t('platform.plansTitle')} subtitle={t('platform.plansSub')}
        action={<LinkButton href="/platform/plans/new">{t('platform.newPlanBtn')}</LinkButton>} />
      <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {plans.map((p) => (
          <li key={p.id}>
            <Link href={`/platform/plans/${p.id}`} className="block h-full rounded-2xl border border-line bg-white p-4 hover:border-brand-500">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <p className="min-w-0 text-lg font-semibold [overflow-wrap:anywhere]">{p.name}</p>
                {p.is_active ? <Badge tone="green">{t('platform.active')}</Badge> : <Badge>{t('platform.inactive')}</Badge>}
              </div>
              <p className="text-muted">{Number(p.price_monthly) ? t('platform.perMonth', { amount: inr(p.price_monthly) }) : p.code === 'enterprise' ? t('platform.customPrice') : t('platform.free')}
                {p.trial_days ? ` · ${t('platform.dayTrial', { days: p.trial_days })}` : ''}</p>
              <ul className="mt-2 text-sm text-muted">
                {Object.entries(LIMITS).slice(0, 4).map(([k, label]) => (
                  <li key={k}>{t.dyn(`platform.limit.${k}`, label)}: {p.limits[k] ?? t('platform.unlimited')}</li>
                ))}
              </ul>
              <p className="mt-2 text-sm font-medium">{p.subscribers === 1 ? t('platform.subscribersOne') : t('platform.subscribers', { count: p.subscribers })}</p>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
