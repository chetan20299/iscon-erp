import Link from 'next/link';
import { Card, buttonClass } from '@/components/ui';
import { getT } from '@/lib/i18n/server';

export default async function NoAccessPage() {
  const t = await getT();
  return (
    <Card>
      <h1 className="text-2xl font-bold">{t('auth.noPermission')}</h1>
      <p className="mt-2 text-muted">{t('auth.noPermissionBody')}</p>
      <Link href="/" className={`${buttonClass('primary', true)} mt-5`}>{t('common.goHome')}</Link>
    </Card>
  );
}
