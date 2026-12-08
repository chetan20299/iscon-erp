import type { Metadata } from 'next';
import { Card, LinkButton, PageHeader, inr } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n/server';
import { FEATURES, type Feature } from '@/lib/plans';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('admin.up.metaTitle') };
}

export default async function UpgradePage({ searchParams }: { searchParams: Promise<{ feature?: string }> }) {
  const ctx = await requireTenant();
  const { feature } = await searchParams;
  const t = await getT();
  const name = feature && feature in FEATURES ? t.dyn(`admin.feature.${feature}`, FEATURES[feature as Feature]) : null;
  const plans = await withTenant(ctx, (tx) => tx`
    SELECT name, code, price_monthly FROM subscription_plans
    WHERE is_active AND ${feature ?? ''}::text = ANY(features) ORDER BY price_monthly NULLS LAST`);
  return (
    <div className="space-y-4">
      <PageHeader title={t('admin.up.title')} subtitle={t('admin.up.onPlan', { plan: ctx.subscription?.planName ?? t('admin.up.current') })} />
      <Card>
        <p className="text-lg">{name ? t('admin.up.notIncluded', { name }) : t('admin.up.moduleNotIncluded')}</p>
        {plans.length > 0 && (
          <ul className="mt-3 space-y-1">
            {plans.map((p) => <li key={p.code}>{p.name} · {Number(p.price_monthly) > 0 ? t('admin.up.perMonth', { price: inr(p.price_monthly) }) : t('admin.up.onRequest')}</li>)}
          </ul>
        )}
        <p className="mt-3 text-muted">{t('admin.up.body')}</p>
        <div className="mt-4 flex flex-wrap gap-2">
          <LinkButton href="/billing">{t('admin.up.see')}</LinkButton>
          <LinkButton href="/dashboard" variant="secondary">{t('admin.up.backHome')}</LinkButton>
        </div>
      </Card>
    </div>
  );
}
