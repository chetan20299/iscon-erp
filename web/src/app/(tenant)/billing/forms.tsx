'use client';
import { useActionState } from 'react';
import { cancelPlanAction, cancelPlanChangeAction, choosePlanAction, undoCancelAction } from '@/app/actions/billing';
import { SubmitButton, toast } from '@/components/client';
import { Alert } from '@/components/ui';
import type { FormState } from '@/lib/forms';
import { useT } from '@/lib/i18n/client';

export function ChoosePlanForm({ planId, cycle, label, confirm }: { planId: string; cycle: string; label: string; confirm?: string }) {
  const t = useT();
  const [state, action] = useActionState(choosePlanAction, undefined);
  return (
    <form action={action} className="space-y-3">
      {state?.error && <Alert>{state.error}</Alert>}
      {state?.ok && <Alert tone="green">{state.ok}</Alert>}
      <input type="hidden" name="planId" value={planId} />
      <input type="hidden" name="cycle" value={cycle} />
      <div className="form-actions"><SubmitButton full confirm={confirm} pendingLabel={t('finance.bill.wait')}>{label}</SubmitButton></div>
    </form>
  );
}

export function CancelChangeForm() {
  const t = useT();
  const [state, action] = useActionState(cancelPlanChangeAction, undefined);
  return (
    <form action={action} className="space-y-3">
      {state?.error && <Alert>{state.error}</Alert>}
      {state?.ok && <Alert tone="green">{state.ok}</Alert>}
      <div className="form-actions"><SubmitButton full variant="secondary">{t('finance.bill.keepCurrent')}</SubmitButton></div>
    </form>
  );
}

/** Cancel at the end of the period (with a confirm popup), or undo that before the date. */
export function CancelPlanForm({ undo, endsOn }: { undo: boolean; endsOn: string }) {
  const t = useT();
  // Toast: the page refreshes and swaps this form (cancel ⇄ undo), which would drop an inline message.
  const [state, action] = useActionState(async (s: FormState, fd: FormData) => {
    const r = await (undo ? undoCancelAction : cancelPlanAction)(s, fd);
    if (r?.ok) toast.success(r.ok);
    return r;
  }, undefined);
  return (
    <form action={action} className="space-y-3">
      {state?.error && <Alert>{state.error}</Alert>}
      {state?.ok && <Alert tone="green">{state.ok}</Alert>}
      <div className="form-actions">
        {undo
          ? <SubmitButton full pendingLabel={t('finance.bill.wait')}>{t('finance.bill.keep')}</SubmitButton>
          : <SubmitButton full variant="danger" pendingLabel={t('finance.bill.wait')} confirmLabel={t('finance.bill.yesCancel')}
              confirm={t('finance.bill.cancelConfirm', { date: endsOn })}>
              {t('finance.bill.cancelPlan')}
            </SubmitButton>}
      </div>
    </form>
  );
}
