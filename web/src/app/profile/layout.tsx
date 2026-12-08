import { redirect } from 'next/navigation';
import { AppShell } from '@/components/app-shell';
import { PLATFORM_NAV, TENANT_NAV, visibleNav } from '@/lib/nav';
import { getT } from '@/lib/i18n/server';
import { getSession, requireTenant } from '@/lib/session';

// My Account is shared: tenant users see it inside their business shell, Super Admins inside theirs.
export default async function ProfileLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session) redirect('/login');
  const t = await getT();
  if (session.tenantId) {
    const ctx = await requireTenant();
    return <AppShell items={visibleNav(TENANT_NAV, ctx.permissions)} title={ctx.tenant.name}
      subtitle={t('shell.franchiseErp')} userName={ctx.user.fullName} userRole={ctx.role.name} userEmail={ctx.user.email} moreHref="/more">{children}</AppShell>;
  }
  if (!session.user.isPlatformAdmin) redirect('/select-tenant');
  return <AppShell items={PLATFORM_NAV} title={t('shell.superAdmin')} subtitle={t('shell.platform')} userName={session.user.fullName} userRole={t('shell.superAdmin')} userEmail={session.user.email}>{children}</AppShell>;
}
