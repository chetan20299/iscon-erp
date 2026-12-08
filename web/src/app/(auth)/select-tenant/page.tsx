import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { logoutAction, selectTenantAction } from '@/app/actions/auth';
import { SubmitButton } from '@/components/client';
import { Badge, Card, EmptyState, buttonClass } from '@/components/ui';
import { withUser } from '@/lib/db';
import { getT } from '@/lib/i18n/server';
import { getSession } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.chooseBusiness') };
}

export default async function SelectTenantPage() {
  const session = await getSession();
  if (!session) redirect('/login');
  if (session.user.mustChangePassword) redirect('/change-password');
  const t = await getT();
  const rows = await withUser(session.user.id, (tx) => tx`
    SELECT t.id, t.name, t.status, r.name AS role
    FROM memberships m JOIN tenants t ON t.id = m.tenant_id JOIN roles r ON r.id = m.role_id
    WHERE m.user_id = ${session.user.id} AND m.status = 'active' ORDER BY t.name`);
  return (
    <Card>
      <h1 className="mb-4 text-2xl font-bold">{t('auth.chooseBusiness')}</h1>
      <div className="space-y-3">
        {rows.length === 0 && <EmptyState title={t('auth.noBusinessAccess')}>{t('auth.askAdminAdd')}</EmptyState>}
        {rows.map((b) => (
          <form key={b.id} action={selectTenantAction} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line p-3">
            <input type="hidden" name="tenantId" value={b.id} />
            <div className="min-w-0">
              <p className="truncate font-semibold">{b.name}</p>
              <p className="text-sm text-muted">{b.role} {b.status !== 'active' && <Badge tone="red">{t('auth.suspended')}</Badge>}</p>
            </div>
            <SubmitButton variant="secondary">{t('common.open')}</SubmitButton>
          </form>
        ))}
        {session.user.isPlatformAdmin && <Link href="/platform" className={buttonClass('primary', true)}>{t('auth.openSuperAdmin')}</Link>}
        <form action={logoutAction}><button className={buttonClass('secondary', true)}>{t('common.logOut')}</button></form>
      </div>
    </Card>
  );
}
