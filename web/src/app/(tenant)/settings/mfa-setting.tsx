import { setTenantMfaRequiredAction } from '@/app/actions/mfa';
import { SubmitButton } from '@/components/client';
import { Alert, Card, SectionTitle } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n/server';
import type { TenantContext } from '@/lib/session';

/** Business rule: Brand Admins must use two-step login. Only a Brand Admin may change it. */
export async function MfaSetting({ ctx, saved }: { ctx: TenantContext; saved?: boolean }) {
  const [t] = await withTenant(ctx, (tx) => tx<{ mfa_required: boolean; is_demo: boolean }[]>`
    SELECT mfa_required, is_demo FROM tenants WHERE id = ${ctx.tenantId}`);
  const admin = ctx.role.code === 'brand_admin';
  const tr = await getT();
  return (
    <section className="my-6">
      <SectionTitle id="security">{tr('admin.mfa.title')}</SectionTitle>
      <Card>
        {saved && <div className="mb-3"><Alert tone="green">{tr('admin.mfa.saved')}</Alert></div>}
        {t.is_demo && <div className="mb-3"><Alert tone="amber">{tr('admin.mfa.demo')}</Alert></div>}
        <form action={setTenantMfaRequiredAction} className="space-y-3">
          <label className="flex items-start gap-3">
            <input type="checkbox" name="required" defaultChecked={t.mfa_required} disabled={!admin} className="mt-1 h-5 w-5 shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="block font-semibold">{tr('admin.mfa.label')}</span>
              <span className="block text-sm text-muted">{tr('admin.mfa.hint')}</span>
            </span>
          </label>
          {admin
            ? <div className="form-actions"><SubmitButton full>{tr('admin.mfa.save')}</SubmitButton></div>
            : <p className="text-sm text-muted">{tr('admin.mfa.onlyAdmin')}</p>}
        </form>
      </Card>
    </section>
  );
}
