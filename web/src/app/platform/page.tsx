import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge, Card, PageHeader, StatTile, fmtDate, inr } from '@/components/ui';
import { dbLatencyMs, withPlatform } from '@/lib/db';
import { getT } from '@/lib/i18n/server';
import { requirePlatformAdmin } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('platform.title') };
}

export default async function PlatformHome() {
  const admin = await requirePlatformAdmin();
  const d = await withPlatform(admin.user.id, async (tx) => {
    const [t] = await tx`
      SELECT count(*)::int AS total,
             count(*) FILTER (WHERE status = 'active')::int AS active,
             count(*) FILTER (WHERE status = 'suspended')::int AS suspended,
             count(*) FILTER (WHERE created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')::int AS new_this_month
      FROM tenants`;
    // Latest subscription per tenant decides its state.
    const [s] = await tx`
      WITH latest AS (SELECT DISTINCT ON (tenant_id) * FROM subscriptions ORDER BY tenant_id, (status IN ('trialing','active','past_due','grace','suspended')) DESC, created_at DESC)
      SELECT count(*) FILTER (WHERE status = 'trialing' AND trial_ends_at > now())::int AS trials,
             count(*) FILTER (WHERE status = 'trialing' AND trial_ends_at BETWEEN now() AND now() + interval '7 days')::int AS trials_ending,
             count(*) FILTER (WHERE status IN ('active','past_due','grace'))::int AS paying,
             count(*) FILTER (WHERE status IN ('expired','cancelled') OR (status = 'trialing' AND trial_ends_at <= now()))::int AS expired,
             coalesce(sum(CASE WHEN status IN ('active','past_due','grace')
                               THEN CASE billing_cycle WHEN 'yearly' THEN price / 12 ELSE price END END), 0)::numeric(14,2) AS mrr
      FROM latest`;
    const [u] = await tx`SELECT count(DISTINCT user_id)::int AS users FROM memberships WHERE status = 'active'`;
    const [m] = await tx`SELECT (SELECT count(*)::int FROM outlets WHERE status = 'active') AS outlets,
      (SELECT count(*)::int FROM warehouses WHERE status = 'active') AS warehouses, (SELECT count(*)::int FROM vendors WHERE status = 'active') AS vendors`;
    const recent = await tx`
      SELECT t.id, t.name, t.status, t.created_at, p.name AS plan, s.status AS sub_status
      FROM tenants t
      LEFT JOIN LATERAL (SELECT * FROM subscriptions WHERE tenant_id = t.id ORDER BY (status IN ('trialing','active','past_due','grace','suspended')) DESC, created_at DESC LIMIT 1) s ON true
      LEFT JOIN subscription_plans p ON p.id = s.plan_id
      ORDER BY t.created_at DESC LIMIT 8`;
    const [b] = await tx`SELECT count(*)::int AS due, coalesce(sum(amount), 0)::numeric(14,2) AS due_amount,
      (SELECT count(*)::int FROM subscriptions WHERE status IN ('grace','past_due','suspended')) AS at_risk,
      (SELECT round(coalesce(sum(size_bytes), 0) / 1048576.0)::int FROM documents) AS storage_mb
      FROM billing_invoices WHERE status = 'due'`;
    const [e] = await tx`SELECT count(*) FILTER (WHERE created_at > now() - interval '24 hours')::int AS day,
      count(*)::int AS month, max(created_at) AS last FROM error_logs WHERE created_at > now() - interval '30 days'`;
    return { t, s, u, m, recent, b, e };
  });
  const latency = await dbLatencyMs().catch(() => null); // same check as /api/v1/health
  const t = await getT();
  const active = t('platform.activeAll');

  return (
    <>
      <PageHeader title={t('platform.overview')} subtitle={t('platform.overviewSub')} />
      <div className="mb-8 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t('platform.businesses')} value={d.t.total} href="/platform/tenants" hint={t('platform.newThisMonth', { count: d.t.new_this_month })} />
        <StatTile label={t('platform.activeSuspended')} value={`${d.t.active} / ${d.t.suspended}`} href="/platform/tenants" />
        <StatTile label={t('platform.mrr')} value={inr(d.s.mrr)} hint={t('platform.mrrHint')} />
        <StatTile label={t('platform.arr')} value={inr(Number(d.s.mrr) * 12)} hint="MRR × 12" />
        <StatTile label={t('platform.paying')} value={d.s.paying} />
        <StatTile label={t('platform.trials')} value={d.s.trials} hint={t('platform.trialsEnding', { count: d.s.trials_ending })} />
        <StatTile label={t('platform.expired')} value={d.s.expired} />
        <StatTile label={t('platform.activeUsers')} value={d.u.users} />
        <StatTile label={t('platform.outlets')} value={d.m.outlets} hint={active} />
        <StatTile label={t('platform.warehouses')} value={d.m.warehouses} hint={active} />
        <StatTile label={t('platform.vendors')} value={d.m.vendors} hint={active} />
        <StatTile label={t('platform.unpaidInvoices')} value={d.b.due} hint={t('platform.unpaidHint', { amount: inr(d.b.due_amount), count: d.b.at_risk })} href="/platform/billing" />
        <StatTile label={t('platform.storage')} value={`${d.b.storage_mb} MB`} hint={t('platform.storageHint')} />
      </div>
      <h2 className="mb-3 text-lg font-semibold">{t('platform.health')}</h2>
      <div className="mb-8 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t('platform.database')} value={latency === null ? t('platform.dbDown') : `${latency} ms`} icon="monitor"
          tone={latency === null ? 'red' : latency > 1000 ? 'saffron' : 'green'}
          hint={latency === null ? t('platform.dbNoAnswer') : latency > 1000 ? t('platform.dbSlow') : t('platform.dbOk')} />
        <StatTile label={t('platform.errors24')} value={d.e.day} href="/platform/errors" icon="alert" tone={d.e.day > 0 ? 'red' : 'green'}
          hint={d.e.last ? t('platform.errorsLast', { count: d.e.month, date: fmtDate(d.e.last, t.locale) }) : t('platform.errorsHint', { count: d.e.month })} />
      </div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{t('platform.newest')}</h2>
        <Link href="/platform/tenants" className="font-semibold text-brand-700 underline">{t('common.viewAll')}</Link>
      </div>
      <Card className="p-0 sm:p-0">
        <ul className="divide-y divide-line">
          {d.recent.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{r.name}</span>
              <span className="flex flex-wrap items-center gap-2 text-sm text-muted">
                {r.plan ?? t('platform.noPlan')} · {fmtDate(r.created_at, t.locale)}
                {r.status !== 'active' && <Badge tone="red">{t('platform.suspended')}</Badge>}
              </span>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
