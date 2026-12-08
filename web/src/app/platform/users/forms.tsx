'use client';
import { useActionState } from 'react';
import { resetUserMfaAction } from '@/app/actions/platform';
import { SubmitButton, toast } from '@/components/client';
import type { FormState } from '@/lib/forms';
import { Alert, Field } from '@/components/ui';
import { useT } from '@/lib/i18n/client';

/** Super Admin: turn off two-step login for a locked-out user. Needs a reason and a confirm. */
export function ResetMfaForm({ userId, email }: { userId: string; email: string }) {
  const t = useT();
  // Toast: after the reset the page refreshes and this form is no longer shown (MFA is off), so an inline message would vanish.
  const [state, action] = useActionState(async (s: FormState, fd: FormData) => {
    const r = await resetUserMfaAction(s, fd);
    if (r?.ok) toast.success(r.ok);
    return r;
  }, undefined);
  if (state?.ok) return <Alert tone="green">{state.ok}</Alert>;
  return (
    <form action={action} className="space-y-3">
      {state?.error && <Alert>{state.error}</Alert>}
      <input type="hidden" name="userId" value={userId} />
      <Field label={t('platform.resetReason')} name="reason" required maxLength={300}
        defaultValue={state?.values?.reason} error={state?.fieldErrors?.reason}
        hint={t('platform.resetHint')} />
      <div className="form-actions">
        <SubmitButton full variant="danger" confirmLabel={t('platform.resetYes')}
          confirm={t('platform.resetConfirm', { email })}>
          {t('platform.resetMfa')}
        </SubmitButton>
      </div>
    </form>
  );
}
