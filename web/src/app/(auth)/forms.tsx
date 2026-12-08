'use client';
import Link from 'next/link';
import { useActionState } from 'react';
import { changePasswordAction, loginAction, registerAction } from '@/app/actions/auth';
import { SubmitButton } from '@/components/client';
import { Alert, Field, SelectField } from '@/components/ui';
import { useT } from '@/lib/i18n/client';

export function LoginForm() {
  const t = useT();
  const [state, action] = useActionState(loginAction, undefined);
  const v = state?.values ?? {}, e = state?.fieldErrors ?? {};
  return (
    <form action={action} className="space-y-4" noValidate>
      {state?.error && <Alert>{state.error}</Alert>}
      <Field label={t('auth.email')} name="email" type="email" autoComplete="username" inputMode="email" required defaultValue={v.email} error={e.email} />
      <Field label={t('auth.password')} name="password" type="password" autoComplete="current-password" required error={e.password} />
      <SubmitButton full>{t('auth.logIn')}</SubmitButton>
      <p className="text-center text-muted">{t('auth.newBusiness')} <Link href="/register" className="font-semibold text-brand-700 underline">{t('auth.startTrial')}</Link></p>
    </form>
  );
}

const INDUSTRIES = ['food_cart', 'qsr', 'restaurant', 'retail', 'services', 'other'] as const;

export function RegisterForm() {
  const t = useT();
  const [state, action] = useActionState(registerAction, undefined);
  const v = state?.values ?? {}, e = state?.fieldErrors ?? {};
  return (
    <form action={action} className="space-y-4" noValidate>
      {state?.error && <Alert>{state.error}</Alert>}
      <fieldset className="space-y-4">
        <legend className="mb-1 text-lg font-semibold">{t('auth.yourBusiness')}</legend>
        <Field label={t('auth.companyName')} name="businessName" required defaultValue={v.businessName} error={e.businessName} hint={t('auth.companyHint')} />
        <Field label={t('auth.brandName')} name="brandName" required defaultValue={v.brandName} error={e.brandName} hint={t('auth.brandHint')} />
        <SelectField label={t('auth.businessType')} name="industry" required defaultValue={v.industry ?? 'food_cart'} options={INDUSTRIES.map((value) => ({ value, label: t(`auth.industry.${value}`) }))} error={e.industry} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('auth.state')} name="state" defaultValue={v.state} error={e.state} autoComplete="address-level1" />
          <Field label={t('auth.city')} name="city" defaultValue={v.city} error={e.city} autoComplete="address-level2" />
        </div>
      </fieldset>
      <fieldset className="space-y-4">
        <legend className="mb-1 text-lg font-semibold">{t('auth.adminLogin')}</legend>
        <Field label={t('auth.yourFullName')} name="fullName" required defaultValue={v.fullName} error={e.fullName} autoComplete="name" />
        <Field label={t('auth.email')} name="email" type="email" inputMode="email" required defaultValue={v.email} error={e.email} autoComplete="email" />
        <Field label={t('auth.mobile')} name="phone" type="tel" inputMode="tel" defaultValue={v.phone} error={e.phone} autoComplete="tel" />
        <Field label={t('auth.password')} name="password" type="password" required error={e.password} autoComplete="new-password" hint={t('auth.passwordHint')} />
        <Field label={t('auth.confirmPassword')} name="confirmPassword" type="password" required error={e.confirmPassword} autoComplete="new-password" />
      </fieldset>
      <SubmitButton full>{t('auth.startTrialButton')}</SubmitButton>
      <p className="text-center text-muted">{t('auth.alreadyRegistered')} <Link href="/login" className="font-semibold text-brand-700 underline">{t('auth.logIn')}</Link></p>
    </form>
  );
}

export function ChangePasswordForm() {
  const t = useT();
  const [state, action] = useActionState(changePasswordAction, undefined);
  const e = state?.fieldErrors ?? {};
  return (
    <form action={action} className="space-y-4" noValidate>
      {state?.error && <Alert>{state.error}</Alert>}
      {state?.ok && <Alert tone="green">{state.ok}</Alert>}
      <Field label={t('auth.currentPassword')} name="currentPassword" type="password" required autoComplete="current-password" error={e.currentPassword} />
      <Field label={t('auth.newPassword')} name="newPassword" type="password" required autoComplete="new-password" error={e.newPassword} hint={t('auth.passwordHint')} />
      <Field label={t('auth.confirmNewPassword')} name="confirmPassword" type="password" required autoComplete="new-password" error={e.confirmPassword} />
      <SubmitButton full>{t('auth.changePassword')}</SubmitButton>
    </form>
  );
}
