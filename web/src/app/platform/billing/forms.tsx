'use client';
import { useActionState } from 'react';
import { extendTrialAction, markInvoicePaidAction, setSubscriptionStatusAction, voidInvoiceAction } from '@/app/actions/billing';
import { SubmitButton, toast } from '@/components/client';
import { Alert, Field } from '@/components/ui';
import type { FormState } from '@/lib/forms';
import { useT } from '@/lib/i18n/client';

function Msg({ state }: { state: FormState }) {
  return <>{state?.error && <Alert>{state.error}</Alert>}{state?.ok && <Alert tone="green">{state.ok}</Alert>}</>;
}

export function ExtendTrialForm({ tenantId }: { tenantId: string }) {
  const t = useT();
  const [state, action] = useActionState(extendTrialAction, undefined);
  const e = state?.fieldErrors ?? {};
  return (
    <form action={action} className="space-y-3">
      <Msg state={state} />
      <input type="hidden" name="tenantId" value={tenantId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('platform.extraDays')} name="days" type="number" inputMode="numeric" min={1} max={90} defaultValue="7" required error={e.days} />
        <Field label={t('platform.reasonOptional')} name="reason" error={e.reason} />
      </div>
      <div className="form-actions"><SubmitButton full variant="secondary">{t('platform.extendTrial')}</SubmitButton></div>
    </form>
  );
}

export function SubscriptionStatusForm({ tenantId, suspended }: { tenantId: string; suspended: boolean }) {
  const t = useT();
  const [state, action] = useActionState(setSubscriptionStatusAction, undefined);
  const e = state?.fieldErrors ?? {};
  return (
    <form action={action} className="space-y-3">
      <Msg state={state} />
      <input type="hidden" name="tenantId" value={tenantId} />
      <input type="hidden" name="status" value={suspended ? 'active' : 'suspended'} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={suspended ? t('platform.reasonReactivate') : t('platform.reasonReadOnly')} name="reason" required error={e.reason} />
        {suspended && <Field label={t('platform.activeDays')} name="days" type="number" inputMode="numeric" min={1} max={366} defaultValue="30" error={e.days} />}
      </div>
      <div className="form-actions">
        <SubmitButton full variant={suspended ? 'primary' : 'danger'}
          confirm={suspended ? undefined : t('platform.readOnlyConfirm')}>
          {suspended ? t('platform.reactivate') : t('platform.suspendReadOnly')}
        </SubmitButton>
      </div>
    </form>
  );
}

export function MarkPaidForm({ invoiceId }: { invoiceId: string }) {
  const t = useT();
  // A paid invoice leaves the unpaid list, and this form with it: confirm with a toast (it outlives the form).
  const [state, action] = useActionState(async (s: FormState, fd: FormData) => {
    const r = await markInvoicePaidAction(s, fd);
    if (r?.ok) toast.success(r.ok);
    return r;
  }, undefined);
  const e = state?.fieldErrors ?? {};
  return (
    <form action={action} className="space-y-3">
      <Msg state={state} />
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('platform.paymentRef')} name="reference" required error={e.reference} />
        <Field label={t('platform.noteOptional')} name="note" error={e.note} />
      </div>
      <div className="form-actions"><SubmitButton full confirm={t('platform.markPaidConfirm')}>{t('platform.markPaid')}</SubmitButton></div>
    </form>
  );
}

export function VoidInvoiceForm({ invoiceId }: { invoiceId: string }) {
  const t = useT();
  const [state, action] = useActionState(async (s: FormState, fd: FormData) => {
    const r = await voidInvoiceAction(s, fd);
    if (r?.ok) toast.success(r.ok); // the cancelled invoice leaves the list with this form
    return r;
  }, undefined);
  return (
    <form action={action} className="space-y-3">
      <Msg state={state} />
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <Field label={t('platform.reasonCancel')} name="reason" required error={state?.fieldErrors?.reason} />
      <div className="form-actions"><SubmitButton full variant="secondary" confirm={t('platform.cancelInvoiceConfirm')}>{t('platform.cancelInvoice')}</SubmitButton></div>
    </form>
  );
}
