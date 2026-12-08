import { AppShell } from '@/components/app-shell';
import { DemoBar } from '@/components/demo';
import { DEMO_MODE } from '@/lib/demo';
import { PLATFORM_NAV } from '@/lib/nav';
import { getT } from '@/lib/i18n/server';
import { requirePlatformAdmin } from '@/lib/session';

export default async function PlatformLayout({ children }: { children: React.ReactNode }) {
  const s = await requirePlatformAdmin();
  const t = await getT();
  return <AppShell items={PLATFORM_NAV} title={t('shell.superAdmin')} subtitle={t('shell.platform')} userName={s.user.fullName} userRole={t('shell.superAdmin')} userEmail={s.user.email}>
    {DEMO_MODE && <DemoBar current={s.user.email} />}{children}</AppShell>;
}
