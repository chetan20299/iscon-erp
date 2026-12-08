'use client';
import { useActionState } from 'react';
import { savePlanAction } from '@/app/actions/platform';
import { SubmitButton } from '@/components/client';
import { Alert, Field } from '@/components/ui';
import { useT } from '@/lib/i18n/client';
import { FEATURES, LIMITS } from '@/lib/plans';

type Plan = {
  id: string; code: string; name: string; description: string; price_monthly: string; price_yearly: string;
  trial_days: number; sort_order: number; limits: Record<string, number | null>; features: string[];
  is_active: boolean; is_public: boolean; razorpay_plan_monthly?: string | null; razorpay_plan_yearly?: string | null;
};

export function PlanForm({ plan, saved }: { plan?: Plan; saved?: boolean }) {
  const t = useT();
  const [state, action] = useActionState(savePlanAction, undefined);
  const e = state?.fieldErrors ?? {}, v = state?.values;
  const val = (k: string, fallback: unknown) => v?.[k] ?? (fallback == null ? '' : String(fallback));
  return (
    <form action={action} className="space-y-5" noValidate>
      {saved && !state && <Alert tone="green">{t('platform.planSaved')}</Alert>}
      {state?.error && <Alert>{state.error}</Alert>}
      <input type="hidden" name="id" value={plan?.id ?? ''} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('platform.f.planName')} name="name" required defaultValue={val('name', plan?.name)} error={e.name} />
        <Field label={t('platform.f.code')} name="code" required defaultValue={val('code', plan?.code)} error={e.code} hint={t('platform.f.codeHint')} />
        <Field label={t('platform.f.description')} name="description" className="sm:col-span-2" defaultValue={val('description', plan?.description)} error={e.description} />
        <Field label={t('platform.f.priceMonthly')} name="priceMonthly" type="number" inputMode="decimal" min={0} step="0.01" required defaultValue={val('priceMonthly', plan?.price_monthly ?? 0)} error={e.priceMonthly} />
        <Field label={t('platform.f.priceYearly')} name="priceYearly" type="number" inputMode="decimal" min={0} step="0.01" required defaultValue={val('priceYearly', plan?.price_yearly ?? 0)} error={e.priceYearly} />
        <Field label={t('platform.f.trialDays')} name="trialDays" type="number" inputMode="numeric" min={0} max={365} required defaultValue={val('trialDays', plan?.trial_days ?? 0)} error={e.trialDays} />
        <Field label={t('platform.f.sortOrder')} name="sortOrder" type="number" inputMode="numeric" min={0} required defaultValue={val('sortOrder', plan?.sort_order ?? 10)} error={e.sortOrder} />
        <Field label={t('platform.f.rzpMonthly')} name="razorpayPlanMonthly" defaultValue={val('razorpayPlanMonthly', plan?.razorpay_plan_monthly)} error={e.razorpayPlanMonthly} hint={t('platform.f.rzpHint')} />
        <Field label={t('platform.f.rzpYearly')} name="razorpayPlanYearly" defaultValue={val('razorpayPlanYearly', plan?.razorpay_plan_yearly)} error={e.razorpayPlanYearly} />
      </div>
      <fieldset className="rounded-xl border border-line p-4">
        <legend className="px-1 font-semibold">{t('platform.f.limits')} <span className="font-normal text-muted">{t('platform.f.emptyUnlimited')}</span></legend>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Object.entries(LIMITS).map(([k, label]) => (
            <Field key={k} label={t.dyn(`platform.limit.${k}`, label)} name={k} type="number" inputMode="numeric" min={0} defaultValue={val(k, plan?.limits?.[k])} error={e[k]} />
          ))}
        </div>
      </fieldset>
      <fieldset className="rounded-xl border border-line p-4">
        <legend className="px-1 font-semibold">{t('platform.f.features')}</legend>
        <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
          {Object.entries(FEATURES).map(([k, label]) => (
            <label key={k} className="flex min-h-11 items-center gap-3">
              <input type="checkbox" name="features" value={k} defaultChecked={plan?.features.includes(k)} className="h-5 w-5 shrink-0 accent-brand-700" />{t.dyn(`admin.feature.${k}`, label)}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap gap-6">
        <label className="flex min-h-11 items-center gap-3"><input type="checkbox" name="isActive" defaultChecked={plan?.is_active ?? true} className="h-5 w-5 shrink-0 accent-brand-700" />{t('platform.f.isActive')}</label>
        <label className="flex min-h-11 items-center gap-3"><input type="checkbox" name="isPublic" defaultChecked={plan?.is_public ?? true} className="h-5 w-5 shrink-0 accent-brand-700" />{t('platform.f.isPublic')}</label>
      </div>
      <div className="form-actions"><SubmitButton full>{t('platform.f.savePlan')}</SubmitButton></div>
    </form>
  );
}
