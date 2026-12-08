import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge, LinkButton, PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { ALL_PERMISSIONS } from '@/lib/permissions';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('admin.roles.title') };
}

export default async function RolesPage() {
  const ctx = await requireTenant('roles.manage');
  const roles = await withTenant(ctx, (tx) => tx`
    SELECT r.id, r.name, r.description, r.code, r.is_system, cardinality(r.permissions) AS n,
           (SELECT count(*) FROM memberships m WHERE m.role_id = r.id AND m.status = 'active')::int AS members
    FROM roles r ORDER BY r.is_system DESC, r.name`);
  const t = await getT();
  return (
    <>
      <PageHeader title={t('admin.roles.title')} subtitle={t('admin.roles.subtitle')}
        action={<LinkButton href="/roles/new">{t('admin.roles.new')}</LinkButton>} />
      <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {roles.map((r) => (
          <li key={r.id}>
            <Link href={`/roles/${r.id}`} className="block h-full rounded-2xl border border-line bg-white p-4 hover:border-brand-500">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <p className="min-w-0 font-semibold [overflow-wrap:anywhere]">{r.name}</p>
                {r.is_system ? <Badge tone="blue">{t('admin.roles.builtIn')}</Badge> : <Badge>{t('admin.roles.custom')}</Badge>}
              </div>
              <p className="mt-1 text-muted">{r.description}</p>
              <p className="mt-2 text-sm text-muted">
                {t('admin.roles.count', { perms: r.code === 'brand_admin' ? ALL_PERMISSIONS.length : r.n, staff: r.members })}
              </p>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
