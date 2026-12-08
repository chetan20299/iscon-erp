import Link from 'next/link';
import { Card, PageHeader } from '@/components/ui';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';
import { RoleEditor } from '../role-form';

export default async function NewRolePage() {
  await requireTenant('roles.manage');
  const t = await getT();
  return (
    <div className="space-y-4">
      <Link href="/roles" className="font-semibold text-brand-700 underline">{t('admin.roles.all')}</Link>
      <PageHeader title={t('admin.roles.newTitle')} subtitle={t('admin.roles.newSubtitle')} />
      <Card><RoleEditor /></Card>
    </div>
  );
}
