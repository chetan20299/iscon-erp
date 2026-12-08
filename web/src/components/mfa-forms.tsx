'use client';
// Two-step login forms, shared by the login step (/mfa) and My Account.
import Link from 'next/link';
import { useActionState, useMemo, useState } from 'react';
import { mfaDisableAction, mfaEnrolAction, mfaNewCodesAction, mfaVerifyAction } from '@/app/actions/mfa';
import { SubmitButton } from '@/components/client';
import { Alert, Field, buttonClass } from '@/components/ui';
import type { FormState } from '@/lib/forms';
import { useT } from '@/lib/i18n/client';
import { qrPath } from '@/lib/qr';

const ACTIONS = { verify: mfaVerifyAction, enrol: mfaEnrolAction, newCodes: mfaNewCodesAction, disable: mfaDisableAction };

/** One code box + button. After set-up / new codes it shows the recovery codes once instead. */
export function MfaCodeForm({ kind, submit, hint, allowRecovery = false, doneHref, confirm }: {
  kind: keyof typeof ACTIONS; submit: string; hint?: string; allowRecovery?: boolean; doneHref?: string; confirm?: string;
}) {
  const t = useT();
  const [state, action] = useActionState<FormState, FormData>(ACTIONS[kind], undefined);
  if (state?.data?.codes) return <RecoveryCodes codes={state.data.codes.split('\n')} message={state.ok} doneHref={doneHref} />;
  return (
    <form action={action} className="space-y-4" noValidate>
      {state?.error && <Alert>{state.error}</Alert>}
      {state?.ok && <Alert tone="green">{state.ok}</Alert>}
      <Field label={allowRecovery ? t('platform.mfa.codeOrRecovery') : t('platform.mfa.code6')} name="code" required
        autoComplete="one-time-code" inputMode={allowRecovery ? 'text' : 'numeric'} autoCapitalize="characters" spellCheck={false}
        maxLength={allowRecovery ? 40 : 6} hint={hint} className="font-mono text-lg tracking-widest" />
      <div className="form-actions"><SubmitButton full confirm={confirm} pendingLabel={t('platform.mfa.checking')}>{submit}</SubmitButton></div>
    </form>
  );
}

function RecoveryCodes({ codes, message, doneHref }: { codes: string[]; message?: string; doneHref?: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-4">
      {message && <Alert tone="green">{message}</Alert>}
      <Alert tone="amber" title={t('platform.mfa.saveCodesTitle')}>{t('platform.mfa.saveCodesBody')}</Alert>
      <ol className="grid grid-cols-1 gap-2 rounded-xl border border-line bg-brand-50 p-4 font-mono text-base sm:grid-cols-2" aria-label={t('platform.mfa.recoveryCodes')}>
        {codes.map((c) => <li key={c} className="break-all">{c}</li>)}
      </ol>
      <div className="form-actions flex flex-wrap gap-2">
        <button type="button" className={buttonClass('secondary')}
          onClick={() => navigator.clipboard?.writeText(codes.join('\n')).then(() => setCopied(true), () => {})}>
          {copied ? t('platform.mfa.copied') : t('platform.mfa.copyCodes')}
        </button>
        {/* full page load: the session cookie was just replaced */}
        {doneHref && <Link href={doneHref} prefetch={false} className={buttonClass('primary')}>{t('platform.mfa.savedContinue')}</Link>}
      </div>
    </div>
  );
}

/** The secret to type into an authenticator app, plus a link that opens the app directly on a phone. */
export function MfaSecret({ secret, uri }: { secret: string; uri: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const qr = useMemo(() => qrPath(uri), [uri]);
  return (
    <div className="space-y-3">
      <ol className="list-decimal space-y-2 pl-5 text-sm">
        <li>{t('platform.mfa.step1')}</li>
        <li>{t('platform.mfa.step2', { open: '{open}' }).split('{open}').map((part, i) => i ? <span key={i}><strong>{t('platform.mfa.openApp')}</strong>{part}</span> : part)}</li>
        <li>{t('platform.mfa.step3')}</li>
      </ol>
      <svg viewBox={`0 0 ${qr.size} ${qr.size}`} shapeRendering="crispEdges" role="img" aria-label={t('platform.mfa.qrLabel')}
        data-testid="mfa-qr" className="h-auto w-full max-w-[14rem] rounded-xl border border-line">
        <rect width={qr.size} height={qr.size} fill="#fff" /><path d={qr.d} fill="#000" />
      </svg>
      <div className="rounded-xl border border-line bg-brand-50 p-3">
        <p className="text-sm text-muted">{t('platform.mfa.setupKey')}</p>
        <p className="break-all font-mono text-lg font-semibold tracking-wider" data-testid="mfa-secret">{secret.match(/.{1,4}/g)!.join(' ')}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <a href={uri} className={buttonClass('secondary')}>{t('platform.mfa.openApp')}</a>
        <button type="button" className={buttonClass('secondary')}
          onClick={() => navigator.clipboard?.writeText(secret).then(() => setCopied(true), () => {})}>{copied ? t('platform.mfa.keyCopied') : t('platform.mfa.copyKey')}</button>
      </div>
    </div>
  );
}
