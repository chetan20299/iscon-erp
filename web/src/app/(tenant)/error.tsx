'use client';
import { useEffect } from 'react';
import { Icon } from '@/components/icon';
import { buttonClass } from '@/components/ui';
import { useT } from '@/lib/i18n/client';

// Shown when a screen fails to load. Nothing was saved by a failed page load, so retrying is always safe.
export default function ErrorScreen({ error, retry }: { error: unknown; retry: () => void }) {
  const t = useT();
  useEffect(() => { console.error(error); }, [error]);
  const offline = typeof navigator !== 'undefined' && !navigator.onLine;
  return (
    <div role="alert" className="mx-auto flex max-w-md animate-fade-up flex-col items-center px-4 py-12 text-center">
      <span className="flex h-16 w-16 items-center justify-center rounded-full bg-red-50 text-red-600"><Icon name={offline ? 'wifiOff' : 'alert'} className="h-8 w-8" /></span>
      <h1 className="mt-4 font-display text-2xl font-bold text-brand-800">{offline ? t('error.noInternet') : t('error.screenFailed')}</h1>
      <p className="mt-2 text-muted">{offline ? t('error.offlineBody') : t('error.serverBody')}</p>
      <div className="mt-6 flex w-full flex-col gap-2 sm:flex-row sm:justify-center">
        <button type="button" onClick={retry} className={buttonClass('primary')}><Icon name="refresh" className="h-5 w-5" />{t('common.tryAgain')}</button>
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- full reload clears a broken client state */}
        <a href="/" className={buttonClass('secondary')}>{t('common.goHome')}</a>
      </div>
    </div>
  );
}
