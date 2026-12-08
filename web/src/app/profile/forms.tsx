'use client';
import { useActionState } from 'react';
import { updateProfileAction } from '@/app/actions/team';
import { SubmitButton } from '@/components/client';
import { Alert, Field, SelectField } from '@/components/ui';
import { LOCALES, LOCALE_NAMES } from '@/lib/i18n';
import { useT } from '@/lib/i18n/client';

export function ProfileForm({ fullName, phone, language }: { fullName: string; phone: string; language: string }) {
  const t = useT();
  const [state, action] = useActionState(updateProfileAction, undefined);
  const e = state?.fieldErrors ?? {};
  return (
    <form action={action} className="space-y-4" noValidate>
      {state?.error && <Alert>{state.error}</Alert>}
      {state?.ok && <Alert tone="green">{state.ok}</Alert>}
      <Field label={t('profile.fullName')} name="fullName" required defaultValue={state?.values?.fullName ?? fullName} error={e.fullName} autoComplete="name" />
      <Field label={t('auth.mobile')} name="phone" type="tel" inputMode="tel" defaultValue={state?.values?.phone ?? phone} error={e.phone} />
      <SelectField label={t('lang.label')} name="language" defaultValue={state?.values?.language ?? language}
        options={LOCALES.map((l) => ({ value: l, label: LOCALE_NAMES[l] }))} />
      <SubmitButton>{t('common.save')}</SubmitButton>
    </form>
  );
}
