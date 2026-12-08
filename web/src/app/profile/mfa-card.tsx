import { mfaStartAction } from '@/app/actions/mfa';
import { SubmitButton } from '@/components/client';
import { MfaCodeForm, MfaSecret } from '@/components/mfa-forms';
import { Alert, Badge, Card, fmtDateTime } from '@/components/ui';
import { withUser } from '@/lib/db';
import { decryptSecret, mfaRow, otpauthUri, recoveryCodesLeft } from '@/lib/mfa';
import { getT } from '@/lib/i18n/server';
import type { Session } from '@/lib/session';

/** My Account → two-step login: set up, new recovery codes, turn off. */
export async function MfaCard({ session, notice }: { session: Session; notice?: string }) {
  const t = await getT();
  const uid = session.user.id;
  const { row, left, required } = await withUser(uid, async (tx) => {
    const [{ required }] = await tx<{ required: boolean }[]>`SELECT auth_mfa_required(${uid}) AS required`;
    return { row: await mfaRow(tx, uid), left: await recoveryCodesLeft(tx, uid), required };
  });
  const on = !!row?.enabled_at;
  return (
    <Card>
      <div id="mfa" className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="min-w-[10rem] flex-1 text-lg font-semibold">{t('auth.twoStep')}</h2>
        {on ? <Badge tone="green">{t('common.on')}</Badge> : <Badge tone={required ? 'red' : 'gray'}>{required ? t('common.required') : t('common.off')}</Badge>}
      </div>
      {notice === 'recovery-used' && <div className="mb-3"><Alert tone="amber">{t('profile.mfaRecoveryUsed', { left })}</Alert></div>}
      {!on && !(notice === 'setup' && row) && (
        <>
          <p className="mb-3 text-muted">{t('profile.mfaIntro')}</p>
          <form action={mfaStartAction} className="form-actions"><SubmitButton full>{t('auth.setupTwoStep')}</SubmitButton></form>
        </>
      )}
      {!on && notice === 'setup' && row && (
        <div className="space-y-4">
          <MfaSecret secret={decryptSecret(row.secret_enc)} uri={otpauthUri(decryptSecret(row.secret_enc), session.user.email)} />
          <MfaCodeForm kind="enrol" submit={t('auth.turnOnTwoStep')} doneHref="/profile" />
        </div>
      )}
      {on && (
        <div className="space-y-5">
          <p className="text-muted">{t('profile.mfaOnSince', { when: fmtDateTime(row!.enabled_at!, t.locale), left })}</p>
          <details className="rounded-xl border border-line p-3">
            <summary className="cursor-pointer font-semibold">{t('profile.mfaNewCodes')}</summary>
            <div className="mt-3"><MfaCodeForm kind="newCodes" submit={t('profile.mfaMakeCodes')} hint={t('profile.mfaNewCodesHint')} /></div>
          </details>
          {required
            ? <p className="text-sm text-muted">{t('profile.mfaRequired')}</p>
            : (
              <details className="rounded-xl border border-line p-3">
                <summary className="cursor-pointer font-semibold">{t('profile.mfaTurnOffTitle')}</summary>
                <div className="mt-3"><MfaCodeForm kind="disable" submit={t('profile.mfaTurnOff')} confirm={t('profile.mfaTurnOffConfirm')} /></div>
              </details>
            )}
        </div>
      )}
    </Card>
  );
}
