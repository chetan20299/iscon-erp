import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { ChangePasswordForm } from '@/app/(auth)/forms';
import { logoutAllDevicesAction } from '@/app/actions/auth';
import { SubmitButton } from '@/components/client';
import { Icon } from '@/components/icon';
import { Badge, Card, PageHeader, fmtDateTime } from '@/components/ui';
import { appDb, withUser } from '@/lib/db';
import { getT } from '@/lib/i18n/server';
import { getSession } from '@/lib/session';
import type { T } from '@/lib/i18n';
import { ProfileForm } from './forms';
import { MfaCard } from './mfa-card';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('profile.title') };
}

/** "Edge on Windows" from a user-agent string; good enough to recognise your own phone. */
function deviceName(ua: string | null, t: T) {
  if (!ua) return t('profile.unknownDevice');
  const browser = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /iPhone|iPad/.test(ua) ? 'iPhone / iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'device';
  return t('profile.deviceOn', { browser, os });
}

export default async function ProfilePage({ searchParams }: { searchParams: Promise<{ mfa?: string }> }) {
  const session = await getSession();
  if (!session) redirect('/login');
  const t = await getT();
  const [u] = await withUser(session.user.id, (tx) => tx`SELECT full_name, phone, preferred_language FROM users WHERE id = ${session.user.id}`);
  const devices = await appDb()`
    SELECT id, user_agent, ip, last_seen_at FROM sessions
    WHERE user_id = ${session.user.id} AND revoked_at IS NULL AND expires_at > now() ORDER BY last_seen_at DESC LIMIT 10`;
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('profile.title')} subtitle={session.user.email} icon="user" />
      <Card><h2 className="mb-3 text-lg font-semibold">{t('profile.profile')}</h2>
        <ProfileForm fullName={u.full_name} phone={u.phone ?? ''} language={u.preferred_language} /></Card>
      <Card><h2 className="mb-3 text-lg font-semibold">{t('auth.changePassword')}</h2><ChangePasswordForm /></Card>
      <MfaCard session={session} notice={(await searchParams).mfa} />
      <Card>
        <h2 className="text-lg font-semibold">{t('profile.devices')}</h2>
        <ul className="my-3 divide-y divide-line">
          {devices.map((d) => (
            <li key={d.id} className="flex items-center gap-3 py-3 text-sm">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700"><Icon name={/iPhone|Android|Mobile/.test(d.user_agent ?? '') ? 'phone' : 'monitor'} className="h-5 w-5" /></span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2 font-semibold">{deviceName(d.user_agent, t)}{d.id === session.id && <Badge tone="green">{t('profile.thisDevice')}</Badge>}</span>
                <span className="block truncate text-muted">{t('profile.lastActive', { when: fmtDateTime(d.last_seen_at, t.locale) })}{d.ip ? ` · IP ${d.ip}` : ''}</span>
              </span>
            </li>
          ))}
        </ul>
        <form action={logoutAllDevicesAction}>
          <SubmitButton variant="secondary" confirm={t('profile.logoutAllConfirm')}>{t('profile.logoutAll')}</SubmitButton>
        </form>
      </Card>
    </div>
  );
}
