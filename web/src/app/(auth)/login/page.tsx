import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { DemoPanel } from '@/components/demo';
import { Alert, Card } from '@/components/ui';
import { DEMO_MODE } from '@/lib/demo';
import { getT } from '@/lib/i18n/server';
import { getMfaPendingSession, getSession } from '@/lib/session';
import { LoginForm } from '../forms';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.logIn') };
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ demo?: string; expired?: string }> }) {
  if (await getSession()) redirect('/');
  if (await getMfaPendingSession()) redirect('/mfa'); // password done, code still owed
  const { demo, expired } = await searchParams;
  const t = await getT();
  return (
    <div className="space-y-4">
      <Card>
        <h1 className="mb-4 text-2xl font-bold">{t('auth.logIn')}</h1>
        {expired && <div className="mb-4"><Alert>{t('auth.sessionEnded')}</Alert></div>}
        {demo && <div className="mb-4"><Alert>{t('auth.demoUnavailable')}</Alert></div>}
        <LoginForm />
      </Card>
      {DEMO_MODE && <DemoPanel />}
    </div>
  );
}
