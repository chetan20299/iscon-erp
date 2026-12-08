import type { Metadata } from 'next';
import { ResponsiveList, Tabs } from '@/components/list';
import { Alert, Badge, Card, PageHeader, SectionTitle, cx, fmtDate, inr, inr2, type Tone } from '@/components/ui';
import { CURRENT, HARD_LIMITS, planPrice, usageOf } from '@/lib/billing';
import { withTenant } from '@/lib/db';
import type { T } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';
import { FEATURES, LIMITS, type Feature, type LimitKey, type Limits } from '@/lib/plans';
import { razorpayConfigured } from '@/lib/razorpay';
import { requireTenant } from '@/lib/session';
import { CancelChangeForm, CancelPlanForm, ChoosePlanForm } from './forms';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('nav:/billing') };
}

const STATUS: Record<string, [string, Tone]> = {
  trialing: ['Free trial', 'blue'], active: ['Active', 'green'], past_due: ['Payment failed', 'amber'],
  grace: ['Payment due', 'amber'], suspended: ['Read-only', 'red'],
};
const INVOICE: Record<string, [string, Tone]> = { due: ['Unpaid', 'amber'], paid: ['Paid', 'green'], void: ['Cancelled', 'gray'] };

function UsageBar({ label, used, max, t }: { label: string; used: number; max: number | null | undefined; t: T }) {
  const unlimited = max === null || max === undefined;
  const pct = unlimited ? 0 : max === 0 ? 100 : Math.min(100, Math.round((used / max) * 100));
  return (
    <div>
      <div className="flex flex-wrap justify-between gap-x-3 text-sm">
        <span className="font-semibold">{label}</span>
        <span className="tabular-nums text-muted">{t('finance.bill.usedOf', { used: used.toLocaleString('en-IN'), max: unlimited ? t('finance.bill.unlimitedLower') : max.toLocaleString('en-IN') })}</span>
      </div>
      <div className="mt-1 h-2.5 overflow-hidden rounded-full bg-stone-100" role="progressbar" aria-label={label}
        aria-valuemin={0} aria-valuemax={unlimited ? undefined : max} aria-valuenow={used}>
        <div className={cx('h-full rounded-full', pct >= 100 ? 'bg-red-500' : pct >= 80 ? 'bg-saffron-500' : 'bg-brand-600')} style={{ width: `${unlimited ? 4 : pct}%` }} />
      </div>
    </div>
  );
}

export default async function BillingPage({ searchParams }: { searchParams: Promise<{ cycle?: string; readonly?: string }> }) {
  const ctx = await requireTenant('billing.manage');
  const sp = await searchParams;
  const t = await getT();
  const st = (m: Record<string, [string, Tone]>, pre: string, k: string) => <Badge tone={m[k]?.[1] ?? 'gray'}>{t.dyn(`finance.bill.${pre}.${k}`, m[k]?.[0] ?? k)}</Badge>;
  const cycle = sp.cycle === 'yearly' ? 'yearly' : 'monthly';
  const d = await withTenant(ctx, async (tx) => ({
    sub: (await tx`
      SELECT s.*, p.name AS plan_name, p.price_monthly, p.price_yearly, pp.name AS pending_name
      FROM subscriptions s JOIN subscription_plans p ON p.id = s.plan_id LEFT JOIN subscription_plans pp ON pp.id = s.pending_plan_id
      WHERE s.status IN ${tx(CURRENT)} ORDER BY s.created_at DESC LIMIT 1`)[0],
    plans: await tx`SELECT * FROM subscription_plans WHERE is_active AND is_public AND (price_monthly > 0 OR price_yearly > 0 OR code <> 'free_trial') ORDER BY sort_order`,
    usage: await usageOf(tx, ctx.tenantId),
    invoices: await tx`SELECT i.*, p.name AS plan_name FROM billing_invoices i JOIN subscription_plans p ON p.id = i.plan_id ORDER BY i.created_at DESC LIMIT 24`,
    upgrade: (await tx`SELECT i.number, i.amount, p.name FROM billing_invoices i JOIN subscription_plans p ON p.id = i.plan_id
                       WHERE i.kind = 'upgrade' AND i.status = 'due' ORDER BY i.created_at DESC LIMIT 1`)[0],
    payments: await tx`SELECT y.*, i.number FROM billing_payments y LEFT JOIN billing_invoices i ON i.id = y.invoice_id ORDER BY y.created_at DESC LIMIT 24`,
  }));
  const s = d.sub;
  const limits: Limits = ctx.subscription?.limits ?? {};
  const paying = !!s && (s.status === 'active' || s.status === 'past_due') && Number(s.price) > 0;
  const curMonthly = s ? Number(s.price_monthly) || Number(s.price_yearly) / 12 : 0;
  const online = razorpayConfigured();
  const instructions = process.env.BILLING_PAYMENT_INSTRUCTIONS;
  const due = d.invoices.filter((i) => i.status === 'due');
  const endsOn = s ? fmtDate((s.status === 'trialing' ? s.trial_ends_at : null) ?? s.current_period_end, t.locale) : '';
  const canCancel = !!s && ['trialing', 'active', 'past_due'].includes(s.status);

  return (
    <>
      <PageHeader title={t('nav:/billing')} icon="wallet" subtitle={t('finance.bill.subtitle')} />
      <div className="space-y-4">
        {(sp.readonly || ctx.readOnly) && (
          <Alert title={t('finance.bill.readOnlyTitle')}>{t('finance.bill.readOnlyBody')}</Alert>
        )}
        {!online && (
          <Alert tone="blue" title={t('finance.bill.offlineTitle')}>
            {t('finance.bill.offlineBody')}
            {instructions && <span className="mt-1 block whitespace-pre-line font-semibold">{instructions}</span>}
          </Alert>
        )}

        <Card>
          {s ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-[10rem] flex-1">
                  <p className="text-sm font-semibold text-muted">{t('finance.bill.currentPlan')}</p>
                  <p className="font-display text-2xl font-extrabold text-brand-800">{s.plan_name}</p>
                </div>
                {st(STATUS, 'status', s.status)}
              </div>
              <p className="text-muted">
                {s.status === 'trialing' && t('finance.bill.trialEnds', { date: fmtDate(s.trial_ends_at, t.locale) })}
                {(s.status === 'active' || s.status === 'past_due') && <>{Number(s.price) > 0 ? t(s.billing_cycle === 'yearly' ? 'finance.bill.perYear' : 'finance.bill.perMonth', { price: inr2(s.price) }) : ''}
                  {t(s.cancel_requested_at ? 'finance.bill.endsOn' : s.razorpay_subscription_id ? 'finance.bill.renewsOn' : 'finance.bill.paidUntil', { date: fmtDate(s.current_period_end, t.locale) })}</>}
                {s.status === 'grace' && t('finance.bill.payBy', { date: fmtDate(s.grace_ends_at, t.locale) })}
                {s.status === 'suspended' && t('finance.bill.unlock')}
              </p>
              {s.status_reason && <p className="text-sm text-muted">{s.status_reason}</p>}
              {s.pending_name && (
                <div className="space-y-3 rounded-2xl border border-saffron-200 bg-saffron-50 p-3">
                  <p>{t('finance.bill.changingTo', { plan: s.pending_name, cycle: t.dyn(`finance.bill.cycle.${s.pending_billing_cycle}`, s.pending_billing_cycle), date: fmtDate(s.pending_change_at, t.locale) })}</p>
                  <CancelChangeForm />
                </div>
              )}
              {d.upgrade && (
                <div className="rounded-2xl border border-saffron-200 bg-saffron-50 p-3" data-testid="upgrade-waiting">
                  <p><strong>{t('finance.bill.upgradeWaiting', { plan: d.upgrade.name })}</strong> {t('finance.bill.upgradeWaitingBody', { number: d.upgrade.number, amount: inr2(d.upgrade.amount), plan: s.plan_name })}</p>
                </div>
              )}
              {canCancel && s.cancel_requested_at && (
                <div className="space-y-3 rounded-2xl border border-red-200 bg-red-50 p-3">
                  <p><strong>{t('finance.bill.endsTitle', { date: endsOn })}</strong> {t('finance.bill.endsBody')}</p>
                  <CancelPlanForm undo endsOn={endsOn} />
                </div>
              )}
            </div>
          ) : <Alert>{t('finance.bill.noSub')}</Alert>}
        </Card>

        <SectionTitle>{t('finance.bill.usage')}</SectionTitle>
        <Card>
          <div className="grid gap-4 sm:grid-cols-2">
            {(Object.keys(LIMITS) as LimitKey[]).map((k) => <UsageBar key={k} label={t.dyn(`finance.limit.${k}`, LIMITS[k])} used={d.usage[k]} max={limits[k]} t={t} />)}
          </div>
          <p className="mt-3 text-sm text-muted">{t('finance.bill.usageNote')}</p>
        </Card>

        <SectionTitle>{t('finance.bill.plans')}</SectionTitle>
        <Tabs tabs={[{ href: '/billing', label: t('finance.bill.monthly') }, { href: '/billing?cycle=yearly', label: t('finance.bill.yearly') }]} active={cycle === 'yearly' ? '/billing?cycle=yearly' : '/billing'} />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {d.plans.map((p) => {
            const price = planPrice(p as never, cycle);
            const isCurrent = paying && s?.plan_id === p.id && s?.billing_cycle === cycle;
            const higher = (Number(p.price_monthly) || Number(p.price_yearly) / 12) > curMonthly && s?.billing_cycle === cycle;
            const label = t(!paying ? 'finance.bill.choose' : higher ? 'finance.bill.upgradeNow' : 'finance.bill.switchEnd');
            return (
              <Card key={p.id} className={cx('flex flex-col', isCurrent && 'ring-2 ring-brand-600')}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h3 className="min-w-[8rem] flex-1 text-lg font-bold">{p.name}</h3>
                  {isCurrent && <Badge tone="green">{t('finance.bill.yourPlan')}</Badge>}
                </div>
                <p className="mt-1 font-display text-2xl font-extrabold text-brand-800">
                  {price > 0 ? <>{inr(price)}<span className="text-base font-semibold text-muted"> {t(cycle === 'yearly' ? 'finance.bill.slashYear' : 'finance.bill.slashMonth')}</span></> : t('finance.bill.priceOnRequest')}
                </p>
                {p.description && <p className="mt-1 text-sm text-muted">{p.description}</p>}
                <ul className="mt-3 space-y-1 text-sm">
                  {HARD_LIMITS.map((k) => <li key={k}>{t('finance.bill.limitLine', { n: String((p.limits as Limits)[k] ?? t('finance.bill.unlimited')), what: t.locale === 'en' ? LIMITS[k].toLowerCase() : t.dyn(`finance.limit.${k}`, LIMITS[k]) })}</li>)}
                </ul>
                <details className="mt-2 text-sm">
                  <summary className="cursor-pointer font-semibold text-brand-700">{t('finance.bill.included')}</summary>
                  <ul className="mt-1 list-disc pl-5">{(p.features as string[]).filter((f) => f in FEATURES).map((f) => <li key={f}>{t.dyn(`admin.feature.${f}`, FEATURES[f as Feature])}</li>)}</ul>
                </details>
                <div className="mt-auto pt-3">
                  {isCurrent ? null : price > 0
                    ? <ChoosePlanForm planId={p.id} cycle={cycle} label={label}
                        confirm={paying && !higher ? t('finance.bill.moveConfirm', { plan: p.name }) : undefined} />
                    : <p className="text-sm text-muted">{t('finance.bill.quote')}</p>}
                </div>
              </Card>
            );
          })}
        </div>

        <SectionTitle>{t('finance.bill.invoices')}</SectionTitle>
        {due.length > 0 && !online && <Alert tone="amber">{due.length === 1 ? t('finance.bill.unpaidOne') : t('finance.bill.unpaid', { count: due.length })}</Alert>}
        <ResponsiveList rows={d.invoices} empty={t('finance.bill.noInvoices')} emptyIcon="receipt" columns={[
          { label: t('finance.bill.col.invoice'), primary: true, cell: (i) => i.number },
          { label: t('finance.bill.col.for'), cell: (i) => `${i.plan_name} · ${t.dyn(`finance.bill.cycle.${i.billing_cycle}`, i.billing_cycle)}${i.kind === 'upgrade' ? ` · ${t('finance.bill.upgrade')}` : ''}` },
          { label: t('common.date'), cell: (i) => fmtDate(i.created_at, t.locale) },
          { label: t('common.amount'), align: 'right', cell: (i) => inr2(i.amount) },
          { label: t('common.status'), badge: true, cell: (i) => st(INVOICE, 'invoice', i.status) },
        ]} />

        <SectionTitle>{t('finance.bill.history')}</SectionTitle>
        <ResponsiveList rows={d.payments} empty={t('finance.bill.noPayments')} emptyIcon="wallet" columns={[
          { label: t('common.date'), primary: true, cell: (y) => fmtDate(y.created_at, t.locale) },
          { label: t('finance.bill.col.invoice'), cell: (y) => y.number ?? '—' },
          { label: t('finance.bill.col.method'), cell: (y) => t(y.method === 'razorpay' ? 'finance.bill.online' : 'finance.bill.bankUpi') + (y.reference ? ` · ${y.reference}` : '') },
          { label: t('common.amount'), align: 'right', cell: (y) => inr2(y.amount) },
          { label: t('common.status'), badge: true, cell: (y) => <Badge tone={y.status === 'captured' ? 'green' : 'red'}>{t(y.status === 'captured' ? 'finance.bill.received' : 'finance.bill.failed')}</Badge> },
        ]} />

        {canCancel && !s.cancel_requested_at && (
          <>
            <SectionTitle>{t('finance.bill.cancelPlan')}</SectionTitle>
            <Card className="space-y-3">
              <p className="text-muted">{t('finance.bill.cancelBody', { date: endsOn })}</p>
              <CancelPlanForm undo={false} endsOn={endsOn} />
            </Card>
          </>
        )}
      </div>
    </>
  );
}
