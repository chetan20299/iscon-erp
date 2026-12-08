import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Alert, Card } from '@/components/ui';
import { getT } from '@/lib/i18n/server';
import { getSession } from '@/lib/session';
import { ChangePasswordForm } from '../forms';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.changePassword') };
}

export default async function ChangePasswordPage() {
  const session = await getSession();
  if (!session) redirect('/login');
  const t = await getT();
  return (
    <Card>
      <h1 className="mb-4 text-2xl font-bold">{t('auth.setNewPassword')}</h1>
      {session.user.mustChangePassword && (
        <div className="mb-4"><Alert tone="amber">{t('auth.tempPassword')}</Alert></div>
      )}
      <ChangePasswordForm />
    </Card>
  );
}
