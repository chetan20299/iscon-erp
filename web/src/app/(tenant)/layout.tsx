import { AppShell } from '@/components/app-shell';
import { DemoBar } from '@/components/demo';
import Link from 'next/link';
import { Alert, fmtDate } from '@/components/ui';
import { DEMO_MODE } from '@/lib/demo';
import { TENANT_NAV, visibleNav } from '@/lib/nav';
import { unreadCount } from '@/lib/notifications';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';

export default async function TenantLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireTenant();
  const t = await getT();
  const sub = ctx.subscription;
  const unread = await unreadCount(ctx);
  const trialDaysLeft = sub?.status === 'trialing' ? sub.trialDaysLeft : null;

  return (
    <AppShell items={visibleNav(TENANT_NAV, ctx.permissions)} title={ctx.tenant.name}
      subtitle={t('shell.franchiseErp')} userName={ctx.user.fullName} userRole={ctx.role.name} userEmail={ctx.user.email} moreHref="/more" unread={unread}>
      {DEMO_MODE && ctx.tenant.isDemo && <DemoBar current={ctx.user.email} />}
      {!sub && <div className="mb-4"><Alert tone="red">{t('shell.noSubscription')}</Alert></div>}
      {trialDaysLeft !== null && trialDaysLeft <= 7 && (
        <div className="mb-4">
          <Alert tone={trialDaysLeft <= 0 ? 'red' : 'amber'}>
            {trialDaysLeft <= 0 ? t('shell.trialEnded') : trialDaysLeft === 1 ? t('shell.trialLeftOne') : t('shell.trialLeft', { days: trialDaysLeft })}
            {' '}<Link href="/billing" className="font-semibold underline">{t('shell.choosePlan')}</Link> {t('shell.toContinue')}
          </Alert>
        </div>
      )}
      {(sub?.status === 'grace' || sub?.status === 'past_due' || ctx.readOnly) && sub && (
        <div className="mb-4">
          <Alert tone={ctx.readOnly ? 'red' : 'amber'}>
            {ctx.readOnly ? t('shell.readOnly')
              : sub.status === 'past_due' ? t('shell.pastDue')
              : t('shell.paymentDue', { date: fmtDate(sub.graceEndsAt, t.locale) })}
            {' '}<Link href="/billing" className="font-semibold underline">{t('nav:/billing')}</Link>
          </Alert>
        </div>
      )}
      {children}
    </AppShell>
  );
}
