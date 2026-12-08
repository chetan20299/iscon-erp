import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { alertDecisionAction } from '@/app/actions/risk';
import { DecisionForm } from '@/components/purchase-forms';
import { Alert, Badge, BackLink, Card, PageHeader, SectionTitle, fmtDate, fmtDateTime } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n/server';
import { can } from '@/lib/permissions';
import { RISK_RULES, SEVERITY_TONE, STATUS_LABEL, STATUS_TONE, ruleLabel, type Evidence } from '@/lib/risk';
import { outletScope } from '@/lib/scope';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('finance.risk.alertTitle') };
}

export default async function RiskAlertPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireTenant('risk.view', 'fraud_detection');
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const a = await withTenant(ctx, async (tx) => {
    const [r] = await tx`
      SELECT a.*, o.name AS outlet, u.full_name AS status_name, v.number AS inv_number, rr.threshold
      FROM risk_alerts a LEFT JOIN outlets o ON o.id = a.outlet_id LEFT JOIN users u ON u.id = a.status_by
      LEFT JOIN investigations v ON v.id = a.investigation_id LEFT JOIN risk_rules rr ON rr.code = a.rule_code
      WHERE a.id = ${id} AND (a.outlet_id IS NULL OR EXISTS (SELECT 1 FROM outlets o WHERE o.id = a.outlet_id AND ${outletScope(tx, ctx)}))`;
    return r;
  });
  if (!a) notFound();
  const ev = a.evidence as Evidence;
  const rule = RISK_RULES.find((r) => r.code === a.rule_code);
  const closed = a.status === 'resolved' || a.status === 'dismissed';
  const t = await getT();
  const statusLabel = t.dyn(`finance.risk.status.${a.status}`, STATUS_LABEL[a.status]);
  const [before, after] = t('finance.risk.partOf').split('{link}');
  return (
    <div className="w-full space-y-4">
      <PageHeader back={<BackLink href="/risk">{t('finance.risk.title')}</BackLink>} title={a.title} icon="alert"
        subtitle={t('finance.risk.alertSub', { rule: t.dyn(`finance.rule.${a.rule_code}`, ruleLabel(a.rule_code)), when: fmtDateTime(a.created_at, t.locale) })}
        action={<><Badge tone={SEVERITY_TONE[a.severity as 'high']}>{t.dyn(`finance.risk.sev.${a.severity}`, a.severity)}</Badge><Badge tone={STATUS_TONE[a.status as 'open']}>{statusLabel}</Badge></>} />
      {closed && <Alert tone={a.status === 'resolved' ? 'green' : 'blue'} title={statusLabel}>{a.status_note} · {a.status_name ?? t('common.system')} · {fmtDateTime(a.status_at, t.locale)}</Alert>}
      {a.investigation_id && (
        <Alert tone="amber" title={t('finance.risk.investigation')}>{before}<Link className="underline" href={`/risk/investigations/${a.investigation_id}`}>{a.inv_number}</Link>{after}</Alert>
      )}
      <Card>
        <SectionTitle>{t('finance.risk.numbers')}</SectionTitle>
        <dl className="divide-y divide-line">
          {(ev.facts ?? []).map(([k, v]) => (
            <div key={k} className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 py-2">
              <dt className="text-muted">{k}</dt><dd className="font-semibold tabular-nums [overflow-wrap:anywhere]">{v}</dd>
            </div>
          ))}
        </dl>
        {rule && <p className="mt-3 text-sm text-muted">{t('finance.risk.ruleLine', { help: t.dyn(`finance.ruleHelp.${rule.code}`, rule.help), limit: Number(a.threshold), unit: t.dyn(`finance.unit.${rule.unit}`, rule.unit), from: fmtDate(a.period_start, t.locale), to: fmtDate(a.period_end, t.locale) })}</p>}
      </Card>
      {(ev.links ?? []).length > 0 && (
        <Card>
          <SectionTitle>{t('finance.risk.records')}</SectionTitle>
          <ul className="flex flex-wrap gap-2">
            {ev.links!.map((l) => (
              <li key={l.href}><Link href={l.href} className="inline-flex min-h-11 items-center rounded-full border border-line bg-white px-4 font-semibold text-brand-700 hover:bg-brand-50">{l.label}</Link></li>
            ))}
          </ul>
        </Card>
      )}
      {!closed && can(ctx.permissions, 'risk.investigate') && (
        <Card>
          <SectionTitle>{t('finance.risk.whatNext')}</SectionTitle>
          <p className="mb-3 text-sm text-muted">{t('finance.risk.whatNextBody')}</p>
          <DecisionForm action={alertDecisionAction} hidden={{ id: a.id }} notePlaceholder={t('finance.risk.notePlaceholder')}
            decisions={[
              ...(a.status === 'open' ? [{ value: 'investigate', label: t('finance.risk.startInvestigation') }] : []),
              { value: 'resolve', label: t('finance.risk.resolve'), variant: 'secondary' as const },
              { value: 'dismiss', label: t('finance.risk.dismiss'), variant: 'secondary' as const, confirm: t('finance.risk.dismissConfirm') },
            ]} />
        </Card>
      )}
    </div>
  );
}
