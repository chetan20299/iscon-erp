'use client';
import { useActionState } from 'react';
import { saveRoleAction } from '@/app/actions/team';
import { SubmitButton } from '@/components/client';
import { Alert, Field } from '@/components/ui';
import { useT } from '@/lib/i18n/client';
import { PERMISSION_GROUPS } from '@/lib/permissions';

export function RoleEditor({ role, locked, saved }: {
  role?: { id: string; name: string; description: string; permissions: string[]; outletOnly: boolean; system: boolean }; locked?: boolean; saved?: boolean;
}) {
  const [state, action] = useActionState(saveRoleAction, undefined);
  const t = useT();
  const e = state?.fieldErrors ?? {};
  const granted = new Set(role?.permissions ?? []);
  return (
    <form action={action} className="space-y-5" noValidate>
      {saved && !state && <Alert tone="green">{t('admin.roleEd.saved')}</Alert>}
      {state?.error && <Alert>{state.error}</Alert>}
      {locked && <Alert tone="blue">{t('admin.roleEd.locked')}</Alert>}
      <input type="hidden" name="id" value={role?.id ?? ''} />
      <fieldset disabled={locked} className="space-y-4">
        <Field label={t('admin.roleEd.name')} name="name" required defaultValue={state?.values?.name ?? role?.name} error={e.name} />
        <Field label={t('admin.roleEd.description')} name="description" defaultValue={state?.values?.description ?? role?.description} error={e.description} />
        {!role?.system && (
          <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-1 hover:bg-stone-50">
            <input type="checkbox" name="outletOnly" defaultChecked={role?.outletOnly ?? true} className="h-5 w-5 shrink-0 accent-brand-700" />
            <span className="min-w-0"><span className="font-semibold">{t('admin.roleEd.outletOnly')}</span><span className="block text-sm text-muted">{t('admin.roleEd.outletOnlyHint')}</span></span>
          </label>
        )}
        <div className="grid gap-4 lg:grid-cols-2">
          {PERMISSION_GROUPS.map((g) => (
            <fieldset key={g.group} className="rounded-xl border border-line p-4">
              <legend className="px-1 font-semibold">{t.dyn(`admin.permGroup.${g.group}`, g.group)}</legend>
              <div className="space-y-1">
                {g.items.map(([key, label]) => (
                  <label key={key} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-1 hover:bg-stone-50">
                    <input type="checkbox" name="permissions" value={key} defaultChecked={locked || granted.has(key)}
                      className="h-5 w-5 shrink-0 accent-brand-700" />
                    <span className="min-w-0">{t.dyn(`admin.perm.${key}`, label)}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
        </div>
      </fieldset>
      {!locked && <SubmitButton full>{t('admin.roleEd.save')}</SubmitButton>}
    </form>
  );
}
