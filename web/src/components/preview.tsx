'use client';
// In-app preview for attachments (photo, PDF, other files) and generated documents (the /print views).
// Native <dialog>: Esc closes it; the phone's back button closes it too (one history entry while open).
// Full screen on phones, a large centred sheet from sm up.
import { useEffect, useRef, useState } from 'react';
import { useT } from '@/lib/i18n/client';
import { Icon } from './icon';
import { buttonClass, cx } from './ui';

import type { PreviewKind } from '@/lib/preview-kind';

export function PreviewButton({ href, kind, title, fileName, size, mime, label, compact }: {
  href: string; kind: PreviewKind; title: string; fileName?: string; size?: number; mime?: string; label?: string; compact?: boolean;
}) {
  const t = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [open, setOpen] = useState(false);
  const [fit, setFit] = useState(true);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      history.pushState({ preview: true }, '');
      const onPop = () => setOpen(false);
      window.addEventListener('popstate', onPop);
      return () => window.removeEventListener('popstate', onPop);
    }
    if (!open && d.open) d.close();
  }, [open]);
  const close = () => {
    setOpen(false);
    if (history.state?.preview) history.back();
  };

  return (
    <>
      <button type="button" onClick={() => { setFit(true); setOpen(true); }}
        className={compact ? 'inline-flex min-h-11 items-center gap-1 rounded-full px-3 text-sm font-semibold text-brand-700 hover:bg-brand-50' : buttonClass('secondary')}>
        <Icon name="search" className={compact ? 'h-4 w-4' : 'h-5 w-5'} />{label ?? t('common.preview')}
      </button>
      <dialog ref={ref} onClose={() => open && close()} aria-label={title}
        className="m-0 h-dvh max-h-none w-screen max-w-none border-0 bg-white p-0 text-ink shadow-lift sm:m-auto sm:h-[90dvh] sm:w-[min(64rem,calc(100%-2rem))] sm:rounded-3xl">
        {open && (
          <div className="flex h-full flex-col">
            <div className="flex flex-wrap items-center gap-2 border-b border-line p-2 sm:p-3">
              <p className="min-w-[8rem] flex-1 truncate px-2 font-display font-bold text-brand-800">{title}</p>
              {kind === 'image' && (
                <button type="button" onClick={() => setFit((f) => !f)} className={buttonClass('ghost')}>{fit ? t('ui.actualSize') : t('ui.fitScreen')}</button>
              )}
              {kind === 'page' && (
                <button type="button" onClick={() => frame.current?.contentWindow?.print()} className={buttonClass('primary')}>
                  <Icon name="receipt" className="h-5 w-5" />{t('ui.printSavePdf')}
                </button>
              )}
              <a href={href} target="_blank" rel="noopener" download={kind === 'other' ? fileName ?? true : undefined} className={buttonClass('secondary')}>
                {kind === 'other' ? t('common.download') : t('common.open')}
              </a>
              <button type="button" onClick={close} aria-label={t('ui.closePreview')} className="flex h-12 w-12 items-center justify-center rounded-full hover:bg-stone-100">
                <Icon name="x" />
              </button>
            </div>
            <div className={cx('min-h-0 flex-1 bg-stone-100', kind === 'image' && (fit ? 'flex items-center justify-center p-2' : 'overflow-auto'))}>
              {kind === 'image' && (
                // eslint-disable-next-line @next/next/no-img-element -- private same-origin file
                <img src={href} alt={title} className={fit ? 'max-h-full max-w-full object-contain' : 'max-w-none'} />
              )}
              {(kind === 'pdf' || kind === 'page') && <iframe ref={frame} src={kind === 'page' ? `${href}?embed=1` : href} title={title} className="h-full w-full border-0 bg-white" />}
              {kind === 'other' && (
                <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
                  <Icon name="list" className="h-10 w-10 text-muted" />
                  <p className="break-all font-semibold">{fileName ?? title}</p>
                  <p className="text-sm text-muted">{[mime, size ? `${Math.ceil(size / 1024)} KB` : null].filter(Boolean).join(' · ')}</p>
                  <a href={href} download={fileName ?? true} className={buttonClass('primary')}>{t('common.download')}</a>
                </div>
              )}
            </div>
          </div>
        )}
      </dialog>
    </>
  );
}

/** Preview + Download PDF for a generated document; the print view opens in the same tab and starts printing. */
export function DocumentButtons({ href, title }: { href: string; title: string }) {
  const t = useT();
  return (
    <>
      <PreviewButton href={href} kind="page" title={title} />
      <a href={href} className={buttonClass('secondary')}><Icon name="receipt" className="h-5 w-5" />{t('common.downloadPdf')}</a>
    </>
  );
}
