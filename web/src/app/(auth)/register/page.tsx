import type { Metadata } from 'next';
import { Card } from '@/components/ui';
import { getT } from '@/lib/i18n/server';
import { RegisterForm } from '../forms';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.startTrial') };
}

export default async function RegisterPage() {
  const t = await getT();
  return (
    <Card>
      <h1 className="text-2xl font-bold">{t('auth.startYourTrial')}</h1>
      <p className="mb-4 mt-1 text-muted">{t('auth.trialNote')}</p>
      <RegisterForm />
    </Card>
  );
}
