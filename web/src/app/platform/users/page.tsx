import type { Metadata } from 'next';
import { FilterBar } from '@/components/list';
import { Badge, Card, EmptyState, PageHeader, fmtDate } from '@/components/ui';
import { withPlatform } from '@/lib/db';
import { getT } from '@/lib/i18n/server';
import { requirePlatformAdmin } from '@/lib/session';
import { ResetMfaForm } from './forms';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('platform.users') };
}

/** Find a user by email (all businesses) and help a locked-out one: reset two-step login. */
export default async function PlatformUsersPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const admin = await requirePlatformAdmin();
  const q = ((await searchParams).q ?? '').trim().toLowerCase().slice(0, 120);
  const users = q.length < 3 ? [] : await withPlatform(admin.user.id, (tx) => tx`
    SELECT u.id, u.email, u.full_name, u.is_platform_admin, u.created_at,
           m.enabled_at AS mfa_on,
           (SELECT count(*)::int FROM mfa_recovery_codes c WHERE c.user_id = u.id AND c.used_at IS NULL AND c.revoked_at IS NULL) AS codes_left,
           (SELECT count(*)::int FROM sessions s WHERE s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > now()) AS sessions,
           (SELECT string_agg(t.name, ', ' ORDER BY t.name) FROM memberships ms JOIN tenants t ON t.id = ms.tenant_id
             WHERE ms.user_id = u.id AND ms.status = 'active') AS businesses
    FROM users u LEFT JOIN user_mfa m ON m.user_id = u.id
    WHERE u.email ILIKE ${'%' + q.replace(/[\\%_]/g, (c) => `\\${c}`) + '%'}
    ORDER BY u.email LIMIT 20`);
  const t = await getT();

  return (
    <>
      <PageHeader title={t('platform.users')} icon="users" subtitle={t('platform.usersSub')} />
      <FilterBar q={q} placeholder={t('platform.searchEmail')} />
      {q.length < 3 ? <EmptyState title={t('platform.searchUser')} icon="search">{t('platform.typeEmail')}</EmptyState>
        : users.length === 0 ? <EmptyState title={t('platform.noUsers')} icon="users" />
        : (
          <ul className="space-y-3">
            {users.map((u) => (
              <li key={u.id}>
                <Card className="space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-[10rem] flex-1">
                      <p className="text-lg font-semibold [overflow-wrap:anywhere]">{u.full_name}</p>
                      <p className="break-all text-sm text-muted">{u.email}</p>
                      <p className="text-sm text-muted">
                        {u.is_platform_admin ? t('shell.superAdmin') : u.businesses ?? t('platform.noBusiness')} · {t('platform.joined', { date: fmtDate(u.created_at, t.locale) })} · {u.sessions === 1 ? t('platform.sessionsOne') : t('platform.sessions', { count: u.sessions })}
                      </p>
                    </div>
                    <Badge tone={u.mfa_on ? 'green' : 'gray'}>{u.mfa_on ? t('platform.mfaOnLeft', { count: u.codes_left }) : t('platform.mfaOff')}</Badge>
                  </div>
                  {(u.mfa_on || u.codes_left > 0) && u.id !== admin.user.id && (
                    <details className="border-t border-line pt-3">
                      <summary className="cursor-pointer font-semibold text-brand-700">{t('platform.lockedOut')}</summary>
                      <div className="mt-3"><ResetMfaForm userId={u.id} email={u.email} /></div>
                    </details>
                  )}
                </Card>
              </li>
            ))}
          </ul>
        )}
    </>
  );
}
