import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { Card, PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';
import { RoleEditor } from '../role-form';

export default async function EditRolePage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }>;
}) {
  const ctx = await requireTenant('roles.manage');
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const [role] = await withTenant(ctx, (tx) => tx`SELECT id, name, description, code, permissions, outlet_only FROM roles WHERE id = ${id}`);
  if (!role) notFound();
  const t = await getT();
  return (
    <div className="space-y-4">
      <Link href="/roles" className="font-semibold text-brand-700 underline">{t('admin.roles.all')}</Link>
      <PageHeader title={role.name} subtitle={role.description} />
      <Card>
        <RoleEditor key={String(role.permissions)} saved={!!(await searchParams).saved} locked={role.code === 'brand_admin'}
          role={{ id: role.id, name: role.name, description: role.description, permissions: role.permissions, outletOnly: role.outlet_only, system: !!role.code }} />
      </Card>
    </div>
  );
}
