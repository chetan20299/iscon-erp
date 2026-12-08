'use client';
import { useActionState } from 'react';
import { changeTenantPlanAction, setTenantStatusAction } from '@/app/actions/platform';
import { SubmitButton } from '@/components/client';
import { Alert, Field, SelectField } from '@/components/ui';
import { useT } from '@/lib/i18n/client';

export function TenantStatusForm({ tenantId, status }: { tenantId: string; status: string }) {
  const t = useT();
  const [state, action] = useActionState(setTenantStatusAction, undefined);
  const suspend = status === 'active';
  return (
    <form action={action} className="space-y-3">
      {state?.error && <Alert>{state.error}</Alert>}
      {state?.ok && <Alert tone="green">{state.ok}</Alert>}
      <input type="hidden" name="tenantId" value={tenantId} />
      <input type="hidden" name="status" value={suspend ? 'suspended' : 'active'} />
      {suspend && <Field label={t('platform.suspendReason')} name="reason" required error={state?.fieldErrors?.reason} />}
      <SubmitButton variant={suspend ? 'danger' : 'primary'} confirm={suspend ? t('platform.suspendConfirm') : undefined}>
        {suspend ? t('platform.suspendAccount') : t('platform.activateAccount')}
      </SubmitButton>
    </form>
  );
}

export function ChangePlanForm({ tenantId, plans }: { tenantId: string; plans: { value: string; label: string }[] }) {
  const t = useT();
  const [state, action] = useActionState(changeTenantPlanAction, undefined);
  const e = state?.fieldErrors ?? {};
  return (
    <form action={action} className="space-y-3">
      {state?.error && <Alert>{state.error}</Alert>}
      {state?.ok && <Alert tone="green">{state.ok}</Alert>}
      <input type="hidden" name="tenantId" value={tenantId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField label={t('platform.plan')} name="planId" options={plans} error={e.planId} />
        <SelectField label={t('platform.status')} name="status" options={[{ value: 'active', label: t('platform.activePaid') }, { value: 'trialing', label: t('platform.trial') }]} />
        <SelectField label={t('platform.billing')} name="billingCycle" options={[{ value: 'monthly', label: t('platform.monthly') }, { value: 'yearly', label: t('platform.yearly') }]} />
        <Field label={t('platform.agreedPrice')} name="price" type="number" inputMode="decimal" min={0} step="0.01" required error={e.price} />
        <Field label={t('platform.validMonths')} name="months" type="number" inputMode="numeric" min={1} max={60} defaultValue="1" required error={e.months} />
      </div>
      <SubmitButton>{t('platform.changePlan')}</SubmitButton>
    </form>
  );
}
