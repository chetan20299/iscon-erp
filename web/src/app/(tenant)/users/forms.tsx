'use client';
import { useActionState } from 'react';
import { saveMemberScopeAction } from '@/app/actions/master';
import { inviteUserAction, resetMemberPasswordAction, updateMemberRoleAction } from '@/app/actions/team';
import { SubmitButton } from '@/components/client';
import { Alert, Field, SelectField } from '@/components/ui';
import { useT } from '@/lib/i18n/client';

type Opt = { value: string; label: string };

export function InviteForm({ roles, defaultRole }: { roles: Opt[]; defaultRole?: string }) {
  const [state, action] = useActionState(inviteUserAction, undefined);
  const t = useT();
  const v = state?.values ?? {}, e = state?.fieldErrors ?? {};
  if (state?.ok) {
    return (
      <div className="space-y-4">
        <Alert tone="green">{state.ok}</Alert>
        {state.data?.tempPassword && (
          <div className="rounded-xl border-2 border-brand-500 bg-brand-50 p-4">
            <p className="font-semibold">{t('admin.invite.giveDetails')}</p>
            <p className="mt-2">{t('admin.invite.emailLabel')} <strong className="break-all">{state.data.email}</strong></p>
            <p>{t('admin.invite.tempPassword')} <strong className="font-mono text-lg">{state.data.tempPassword}</strong></p>
            <p className="mt-2 text-sm text-muted">{t('admin.invite.shownOnce')}</p>
          </div>
        )}
        {/* Full page load on purpose: it clears the shown temporary password and resets the form. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/users/new" className="inline-block font-semibold text-brand-700 underline">{t('admin.invite.addAnother')}</a>
      </div>
    );
  }
  return (
    <form action={action} className="space-y-4" noValidate>
      {state?.error && <Alert>{state.error}</Alert>}
      <Field label={t('profile.fullName')} name="fullName" required defaultValue={v.fullName} error={e.fullName} />
      <Field label={t('auth.email')} name="email" type="email" inputMode="email" required defaultValue={v.email} error={e.email} hint={t('admin.invite.emailHint')} />
      <Field label={t('auth.mobile')} name="phone" type="tel" inputMode="tel" defaultValue={v.phone} error={e.phone} />
      <SelectField label={t('admin.col.role')} name="roleId" required defaultValue={v.roleId ?? defaultRole ?? ''} error={e.roleId}
        options={[{ value: '', label: t('admin.invite.chooseRole') }, ...roles]} />
      <SubmitButton full>{t('admin.invite.submit')}</SubmitButton>
    </form>
  );
}

export function ResetPasswordForm({ membershipId, name }: { membershipId: string; name: string }) {
  const [state, action] = useActionState(resetMemberPasswordAction, undefined);
  const t = useT();
  return (
    <form action={action} className="space-y-3">
      {state?.error && <Alert>{state.error}</Alert>}
      {state?.ok && <Alert tone="green">{state.ok}</Alert>}
      {state?.data?.tempPassword && (
        <p className="rounded-xl border-2 border-brand-500 bg-brand-50 p-4">
          {t('admin.invite.tempPassword')} <strong className="font-mono text-lg">{state.data.tempPassword}</strong>
          <span className="mt-1 block text-sm text-muted">{t('admin.reset.shownOnce')}</span>
        </p>
      )}
      <input type="hidden" name="membershipId" value={membershipId} />
      <SubmitButton variant="secondary" confirm={t('admin.reset.confirm', { name })}>{t('admin.reset.submit')}</SubmitButton>
    </form>
  );
}

export function RoleForm({ membershipId, roleId, roles }: { membershipId: string; roleId: string; roles: Opt[] }) {
  const [state, action] = useActionState(updateMemberRoleAction, undefined);
  const t = useT();
  return (
    <form action={action} className="space-y-3">
      {state?.error && <Alert>{state.error}</Alert>}
      {state?.ok && <Alert tone="green">{state.ok}</Alert>}
      <input type="hidden" name="membershipId" value={membershipId} />
      <SelectField label={t('admin.col.role')} name="roleId" defaultValue={roleId} options={roles} />
      <SubmitButton>{t('admin.roleEd.save')}</SubmitButton>
    </form>
  );
}

/** Which outlets / warehouses a staff member works at. Nothing ticked = all (for head-office roles). */
export function ScopeForm({ membershipId, outlets, warehouses, outletIds, warehouseIds }: {
  membershipId: string; outlets: Opt[]; warehouses: Opt[]; outletIds: string[]; warehouseIds: string[];
}) {
  const [state, action] = useActionState(saveMemberScopeAction, undefined);
  const t = useT();
  const group = (title: string, name: string, items: Opt[], on: string[]) => (
    <fieldset>
      <legend className="mb-1 font-medium">{title}</legend>
      {items.length ? (
        <div className="grid gap-1 sm:grid-cols-2">
          {items.map((o) => (
            <label key={o.value} className="flex min-h-11 cursor-pointer items-center gap-3">
              <input type="checkbox" name={name} value={o.value} defaultChecked={on.includes(o.value)} className="h-6 w-6 shrink-0 accent-brand-700" />
              <span className="min-w-0 [overflow-wrap:anywhere]">{o.label}</span>
            </label>
          ))}
        </div>
      ) : <p className="text-sm text-muted">{t('admin.scope.none')}</p>}
    </fieldset>
  );
  return (
    <form action={action} className="space-y-4">
      {state?.error && <Alert>{state.error}</Alert>}
      {state?.ok && <Alert tone="green">{state.ok}</Alert>}
      <input type="hidden" name="membershipId" value={membershipId} />
      {group(t('nav:/outlets'), 'outletIds', outlets, outletIds)}
      {group(t('nav:/warehouses'), 'warehouseIds', warehouses, warehouseIds)}
      <SubmitButton>{t('admin.scope.save')}</SubmitButton>
    </form>
  );
}
