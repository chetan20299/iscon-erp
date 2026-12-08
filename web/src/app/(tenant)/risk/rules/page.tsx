import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { saveRiskRulesAction } from '@/app/actions/risk';
import { ActionForm, type Section } from '@/components/action-form';
import { BackLink, PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n/server';
import { RISK_RULES, ensureRules } from '@/lib/risk';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('finance.risk.rulesTitle') };
}

export default async function RiskRulesPage() {
  const ctx = await requireTenant('risk.investigate', 'fraud_detection');
  if (ctx.scope.outletIds.length) redirect('/no-access'); // Head Office only
  const rows = await withTenant(ctx, async (tx) => {
    await ensureRules(tx);
    return tx<{ code: string; enabled: boolean; threshold: string; severity: string }[]>`SELECT code, enabled, threshold, severity FROM risk_rules`;
  });
  const t = await getT();
  const values: Record<string, string | boolean> = {};
  for (const r of rows) {
    values[`${r.code}.enabled`] = r.enabled;
    values[`${r.code}.threshold`] = String(Number(r.threshold));
    values[`${r.code}.severity`] = r.severity;
  }
  const severity = [{ value: 'high', label: t('finance.risk.sevHighNotify') }, { value: 'medium', label: t('finance.risk.sev.medium') }, { value: 'low', label: t('finance.risk.sev.low') }];
  const sections: Section[] = RISK_RULES.map((r) => ({
    title: t.dyn(`finance.rule.${r.code}`, r.label),
    description: `${t.dyn(`finance.ruleHelp.${r.code}`, r.help)}${r.code === 'expense_budget' ? ` ${t('finance.risk.needsBudgets')}` : ''}`,
    fields: [
      { name: `${r.code}.enabled`, label: t('finance.risk.checkThis'), type: 'checkbox', wide: true },
      { name: `${r.code}.threshold`, label: t('finance.risk.limitUnit', { unit: t.dyn(`finance.unit.${r.unit}`, r.unit) }), type: 'number', inputMode: 'decimal', step: 'any', min: 0, required: true },
      { name: `${r.code}.severity`, label: t('finance.risk.howSerious'), type: 'select', options: severity },
    ],
  }));
  return (
    <div className="mx-auto w-full max-w-5xl">
      <PageHeader back={<BackLink href="/risk">{t('finance.risk.title')}</BackLink>} title={t('finance.risk.rulesTitle')} icon="settings"
        subtitle={t('finance.risk.rulesSubtitle')} />
      <ActionForm action={saveRiskRulesAction} sections={sections} values={values} submitLabel={t('finance.risk.saveRules')} />
    </div>
  );
}
