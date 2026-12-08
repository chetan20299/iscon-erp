import type { Metadata } from 'next';
import { FilterBar, Pagination, Tabs } from '@/components/list';
import { Alert, Badge, Card, EmptyState, PageHeader, StatTile, fmtDate, inr, inr2, type Tone } from '@/components/ui';
import { withPlatform } from '@/lib/db';
import { paging, totalOf } from '@/lib/paging';
import { razorpayConfigured } from '@/lib/razorpay';
import { getT } from '@/lib/i18n/server';
import { requirePlatformAdmin } from '@/lib/session';
import { ChangePlanForm } from '../tenants/forms';
import { ExtendTrialForm, MarkPaidForm, SubscriptionStatusForm, VoidInvoiceForm } from './forms';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('nav:/platform/billing') };
}

const STATUS: Record<string, [string, Tone]> = {
  trialing: ['Trial', 'blue'], active: ['Active', 'green'], past_due: ['Payment failed', 'amber'], grace: ['Grace', 'amber'], suspended: ['Read-only', 'red'],
};
const STATUSES = Object.keys(STATUS);

export default async function PlatformBillingPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const admin = await requirePlatformAdmin();
  const sp = await searchParams;
  const q = (sp.q ?? '').trim();
  const status = STATUSES.includes(sp.status ?? '') ? sp.status! : '';
  const pg = paging(sp, 20);
  const d = await withPlatform(admin.user.id, async (tx) => ({
    subs: await tx`
      SELECT count(*) OVER() AS total_count, s.*, t.name AS tenant, t.contact_email, p.name AS plan, pp.name AS pending_plan
      FROM subscriptions s JOIN tenants t ON t.id = s.tenant_id JOIN subscription_plans p ON p.id = s.plan_id
      LEFT JOIN subscription_plans pp ON pp.id = s.pending_plan_id
      WHERE s.status IN ('trialing','active','past_due','grace','suspended')
        AND (${status}::text = '' OR s.status = ${status})
        AND (${q}::text = '' OR t.name ILIKE ${'%' + q + '%'} OR t.contact_email ILIKE ${'%' + q + '%'})
      ORDER BY (s.status IN ('grace','past_due','suspended')) DESC, coalesce(s.trial_ends_at, s.current_period_end) LIMIT ${pg.limit} OFFSET ${pg.offset}`,
    due: await tx`SELECT i.id, i.tenant_id, i.number, i.amount, i.kind, i.billing_cycle, i.created_at, p.name AS plan
                  FROM billing_invoices i JOIN subscription_plans p ON p.id = i.plan_id WHERE i.status = 'due' ORDER BY i.created_at`,
    plans: await tx`SELECT id, name FROM subscription_plans WHERE is_active ORDER BY sort_order`,
    counts: (await tx`SELECT count(*) FILTER (WHERE status = 'grace')::int AS grace, count(*) FILTER (WHERE status = 'suspended')::int AS suspended,
                             count(*) FILTER (WHERE status = 'past_due')::int AS past_due
                      FROM subscriptions WHERE status IN ('grace','suspended','past_due')`)[0],
  }));
  const dueTotal = d.due.reduce((a, i) => a + Number(i.amount), 0);
  const planOptions = d.plans.map((p) => ({ value: p.id, label: p.name }));
  const t = await getT();
  const st = (s: string) => t.dyn(`platform.st.${s}`, STATUS[s]?.[0] ?? s);
  const cycle = (c: string) => t(c === 'yearly' ? 'platform.yearly' : 'platform.monthly');

  return (
    <>
      <PageHeader title={t('nav:/platform/billing')} icon="wallet" subtitle={t('platform.billingSub')} />
      <Tabs tabs={[{ href: '/platform/billing', label: t('platform.tabSubs') }, { href: '/platform/billing/events', label: t('platform.tabEvents') }]} active="/platform/billing" />
      {!razorpayConfigured() && (
        <div className="mb-4"><Alert tone="blue" title={t('platform.noRzpTitle')}>{t('platform.noRzpBody')}</Alert></div>
      )}
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t('platform.unpaid')} value={d.due.length} hint={inr(dueTotal)} />
        <StatTile label={t('platform.inGrace')} value={d.counts.grace} href="/platform/billing?status=grace" />
        <StatTile label={st('past_due')} value={d.counts.past_due} href="/platform/billing?status=past_due" />
        <StatTile label={st('suspended')} value={d.counts.suspended} href="/platform/billing?status=suspended" />
      </div>
      <FilterBar q={q} placeholder={t('platform.searchBusiness')} selects={[{ name: 'status', label: t('platform.status'), value: status,
        options: [{ value: '', label: t('platform.allStatuses') }, ...STATUSES.map((s) => ({ value: s, label: st(s) }))] }]} />
      {d.subs.length === 0 && <EmptyState title={t('platform.noSubs')} icon="wallet" />}
      <ul className="space-y-3">
        {d.subs.map((s) => {
          const due = d.due.filter((i) => i.tenant_id === s.tenant_id);
          return (
            <li key={s.id}>
              <Card>
                <details>
                  <summary className="flex cursor-pointer list-none flex-wrap items-start justify-between gap-2">
                    <div className="min-w-[10rem] flex-1">
                      <p className="text-lg font-semibold [overflow-wrap:anywhere]">{s.tenant}</p>
                      <p className="text-sm text-muted">
                        {s.plan}{Number(s.price) > 0 ? ` · ${t(s.billing_cycle === 'yearly' ? 'platform.perYear' : 'platform.perMonth', { amount: inr2(s.price) })}` : ''}
                        {' · '}{s.status === 'trialing' ? t('platform.trialEndsLower', { date: fmtDate(s.trial_ends_at, t.locale) }) : s.status === 'grace' ? t('platform.graceEnds', { date: fmtDate(s.grace_ends_at, t.locale) }) : t('platform.periodEndsLower', { date: fmtDate(s.current_period_end, t.locale) })}
                        {s.razorpay_subscription_id ? ' · Razorpay' : ''}
                      </p>
                      {s.pending_plan && <p className="text-sm text-muted">{t('platform.changesTo', { plan: s.pending_plan, date: fmtDate(s.pending_change_at, t.locale) })}</p>}
                      {s.status_reason && <p className="text-sm text-muted [overflow-wrap:anywhere]">{t('platform.reasonIs', { reason: s.status_reason })}</p>}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {due.length > 0 && <Badge tone="amber">{t('platform.unpaidCount', { count: due.length })}</Badge>}
                      <Badge tone={STATUS[s.status][1]}>{st(s.status)}</Badge>
                    </div>
                  </summary>
                  <div className="mt-4 grid gap-6 border-t border-line pt-4 lg:grid-cols-2">
                    {due.map((i) => (
                      <div key={i.id} className="space-y-3 lg:col-span-2">
                        <h3 className="font-semibold [overflow-wrap:anywhere]">{t(i.kind === 'upgrade' ? 'platform.invoiceLineUp' : 'platform.invoiceLine', { number: i.number, amount: inr2(i.amount), plan: i.plan, cycle: cycle(i.billing_cycle), date: fmtDate(i.created_at, t.locale) })}</h3>
                        <div className="grid gap-4 lg:grid-cols-2"><MarkPaidForm invoiceId={i.id} /><VoidInvoiceForm invoiceId={i.id} /></div>
                      </div>
                    ))}
                    {(s.status === 'trialing' || (s.trial_ends_at && ['grace', 'suspended'].includes(s.status))) && (
                      <div><h3 className="mb-2 font-semibold">{t('platform.extendTrial')}</h3><ExtendTrialForm tenantId={s.tenant_id} /></div>
                    )}
                    <div><h3 className="mb-2 font-semibold">{t('platform.subAccess')}</h3><SubscriptionStatusForm tenantId={s.tenant_id} suspended={s.status === 'suspended'} /></div>
                    <div className="lg:col-span-2"><h3 className="mb-2 font-semibold">{t('platform.changePlanManual')}</h3><ChangePlanForm tenantId={s.tenant_id} plans={planOptions} /></div>
                  </div>
                </details>
              </Card>
            </li>
          );
        })}
      </ul>
      <Pagination path="/platform/billing" params={{ q: q || undefined, status: status || undefined }} page={pg.page} size={pg.size} total={totalOf(d.subs)} shown={d.subs.length} />
    </>
  );
}
