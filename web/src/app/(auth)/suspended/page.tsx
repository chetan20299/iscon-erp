import { logoutAction } from '@/app/actions/auth';
import Link from 'next/link';
import { Card, buttonClass } from '@/components/ui';
import { getT } from '@/lib/i18n/server';

export default async function SuspendedPage() {
  const t = await getT();
  return (
    <Card>
      <h1 className="text-2xl font-bold">{t('auth.accountSuspended')}</h1>
      <p className="mt-2 text-muted">{t('auth.suspendedBody')}</p>
      <div className="mt-5 grid gap-3">
        <Link href="/select-tenant" className={buttonClass('secondary', true)}>{t('auth.chooseAnother')}</Link>
        <form action={logoutAction}><button className={buttonClass('primary', true)}>{t('common.logOut')}</button></form>
      </div>
    </Card>
  );
}
