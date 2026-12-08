import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { logoutAction } from '@/app/actions/auth';
import { SubmitButton } from '@/components/client';
import { MfaCodeForm, MfaSecret } from '@/components/mfa-forms';
import { Alert, Card } from '@/components/ui';
import { withUser } from '@/lib/db';
import { beginEnrolment, otpauthUri, pendingSecret } from '@/lib/mfa';
import { getT } from '@/lib/i18n/server';
import { getMfaPendingSession, getSession } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.twoStep') };
}

// Login step 2. Reached only with a session that passed the password and still owes a code (or set-up).
export default async function MfaPage() {
  const s = await getMfaPendingSession();
  if (!s) redirect((await getSession()) ? '/' : '/login');
  const t = await getT();

  if (s.mfaPending === 'verify') {
    return (
      <Card>
        <h1 className="mb-2 text-2xl font-bold">{t('auth.enterCode')}</h1>
        <p className="mb-4 text-muted [overflow-wrap:anywhere]">{t('auth.enterCodeBody', { email: s.user.email })}</p>
        <MfaCodeForm kind="verify" submit={t('auth.verifyLogIn')} allowRecovery
          hint={t('auth.lostPhone')} />
        <CancelLogin />
      </Card>
    );
  }

  // Set-up is required for this account (Super Admin / Brand Admin). Keep the same secret across reloads.
  const secret = await withUser(s.user.id, async (tx) => (await pendingSecret(tx, s.user.id)) ?? (await beginEnrolment(tx, s.user.id)));
  if (!secret) redirect('/login'); // MFA was turned on elsewhere meanwhile: log in again
  return (
    <Card>
      <h1 className="mb-2 text-2xl font-bold">{t('auth.setupTwoStep')}</h1>
      <div className="mb-4"><Alert tone="amber">{t('auth.setupRequired')}</Alert></div>
      <MfaSecret secret={secret} uri={otpauthUri(secret, s.user.email)} />
      <div className="mt-4"><MfaCodeForm kind="enrol" submit={t('auth.turnOnTwoStep')} doneHref="/" /></div>
      <CancelLogin />
    </Card>
  );
}

async function CancelLogin() {
  const t = await getT();
  return (
    <form action={logoutAction} className="mt-4 text-center">
      <SubmitButton variant="ghost" pendingLabel={t('common.loggingOut')}>{t('auth.cancelLogOut')}</SubmitButton>
    </form>
  );
}
