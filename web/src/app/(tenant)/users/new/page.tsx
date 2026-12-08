import type { Metadata } from 'next';
import { Card, PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';
import { InviteForm } from '../forms';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('admin.userNew.metaTitle') };
}

export default async function NewUserPage({ searchParams }: { searchParams: Promise<{ role?: string }> }) {
  const ctx = await requireTenant('users.manage');
  const roles = await withTenant(ctx, (tx) => tx`SELECT id, name, code FROM roles ORDER BY is_system DESC, name`);
  const { role } = await searchParams;
  const t = await getT();
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title={t('admin.userNew.title')} subtitle={t('admin.userNew.subtitle')} />
      <Card><InviteForm roles={roles.map((r) => ({ value: r.id, label: r.name }))} defaultRole={roles.find((r) => r.code === role)?.id} /></Card>
    </div>
  );
}
