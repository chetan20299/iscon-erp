'use client';
// Client-side pieces: toasts, confirm popup, submit button, online status, service worker registration.
import { useLinkStatus } from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useFormStatus } from 'react-dom';
import { useT } from '@/lib/i18n/client';
import { Icon, type IconName } from './icon';
import { Spinner, buttonClass, cx, type ButtonVariant } from './ui';

// ---------- online status ----------
function subscribeOnline(cb: () => void) {
  window.addEventListener('online', cb);
  window.addEventListener('offline', cb);
  return () => { window.removeEventListener('online', cb); window.removeEventListener('offline', cb); };
}
export const useOnline = () => useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);

// ---------- toasts (tiny global store, no library) ----------
type ToastKind = 'success' | 'error' | 'warning' | 'info';
type Toast = { id: number; kind: ToastKind; text: string };
let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
function push(kind: ToastKind, text: string, ms = kind === 'error' ? 7000 : 4000) {
  const id = nextId++;
  toasts = [...toasts.filter((t) => t.text !== text), { id, kind, text }].slice(-3);
  emit();
  setTimeout(() => dismiss(id), ms);
}
function dismiss(id: number) { toasts = toasts.filter((t) => t.id !== id); emit(); }
export const toast = {
  success: (t: string) => push('success', t), error: (t: string) => push('error', t),
  warning: (t: string) => push('warning', t), info: (t: string) => push('info', t),
};
const EMPTY: Toast[] = [];

const TOAST_STYLE: Record<ToastKind, { c: string; i: IconName }> = {
  success: { c: 'border-emerald-200 bg-white text-emerald-900 [&_svg]:text-emerald-600', i: 'check' },
  error: { c: 'border-red-200 bg-white text-red-900 [&_svg]:text-red-600', i: 'alert' },
  warning: { c: 'border-saffron-200 bg-white text-saffron-700 [&_svg]:text-saffron-600', i: 'alert' },
  info: { c: 'border-sky-200 bg-white text-sky-900 [&_svg]:text-sky-600', i: 'info' },
};

export function Toaster() {
  const t = useT();
  const list = useSyncExternalStore((cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; }, () => toasts, () => EMPTY);
  return (
    <div aria-live="polite" className="top-safe pointer-events-none fixed inset-x-0 top-0 z-[60] flex flex-col items-center gap-2 px-3 pt-3">
      {list.map((m) => (
        <div key={m.id} role={m.kind === 'error' ? 'alert' : 'status'}
          className={cx('pointer-events-auto flex w-full max-w-md animate-toast-in items-start gap-3 rounded-2xl border px-4 py-3 shadow-lift', TOAST_STYLE[m.kind].c)}>
          <Icon name={TOAST_STYLE[m.kind].i} className="mt-0.5 h-5 w-5 shrink-0" />
          <p className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">{m.text}</p>
          <button type="button" onClick={() => dismiss(m.id)} aria-label={t('common.closeMessage')} className="-m-1 rounded-full p-1 text-stone-500 hover:bg-stone-100">
            <Icon name="x" className="h-4 w-4" />
          </button>
        </div>
      ))}
    </div>
  );
}

// ---------- confirm popup ----------
/** Accessible confirm dialog on the native <dialog> element (focus trap and Esc come for free). */
export function ConfirmDialog({ open, title, message, confirmLabel, danger, onConfirm, onClose }: {
  open: boolean; title: string; message?: ReactNode; confirmLabel?: string; danger?: boolean; onConfirm: () => void; onClose: () => void;
}) {
  const t = useT();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => { if (e.target === ref.current) onClose(); }}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-3xl border-0 bg-white p-0 text-ink shadow-lift">
      <div className="p-6">
        <span className={cx('mb-3 flex h-12 w-12 items-center justify-center rounded-full', danger ? 'bg-red-50 text-red-600' : 'bg-saffron-50 text-saffron-600')}>
          <Icon name="alert" />
        </span>
        <h2 className="font-display text-xl font-bold text-brand-800">{title}</h2>
        {message && <div className="mt-2 text-muted">{message}</div>}
        <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={onClose} className={buttonClass('secondary')}>{t('common.cancel')}</button>
          <button type="button" onClick={() => { onConfirm(); onClose(); }} className={buttonClass(danger ? 'danger' : 'primary')}>{confirmLabel ?? t('common.yesContinue')}</button>
        </div>
      </div>
    </dialog>
  );
}

/**
 * Submit button that locks while the form is saving (stops double submits)
 * and while offline (changes are never queued or confirmed without the server).
 * `confirm` shows a popup first.
 */
export function SubmitButton({ children, variant = 'primary', full = false, confirm, confirmLabel, pendingLabel, name, value }: {
  children: ReactNode; variant?: ButtonVariant; full?: boolean; confirm?: string; confirmLabel?: string; pendingLabel?: string;
  /** Sent with the form when this button submits it (several buttons, one form). */
  name?: string; value?: string;
}) {
  const t = useT();
  const { pending } = useFormStatus();
  const online = useOnline();
  const [asking, setAsking] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={btn}
        type="submit"
        name={name}
        value={value}
        disabled={pending || !online}
        aria-busy={pending}
        onClick={confirm ? (e) => { if (!asking) { e.preventDefault(); setAsking(true); } } : undefined}
        className={buttonClass(variant, full)}
      >
        {pending ? <><Spinner className="h-5 w-5" />{pendingLabel ?? t('common.saving')}</> : !online ? <><Icon name="wifiOff" className="h-5 w-5" />{t('common.offlineNotSaved')}</> : children}
      </button>
      {confirm && (
        <ConfirmDialog open={asking} title={t('common.pleaseConfirm')} message={confirm} confirmLabel={confirmLabel}
          danger={variant === 'danger'} onClose={() => setAsking(false)}
          onConfirm={() => btn.current?.form?.requestSubmit(btn.current)} />
      )}
    </>
  );
}

// ---------- navigation feedback ----------
/** Shows a small spinner inside a Link while its page is loading. Must be rendered inside <Link>. */
export function LinkPending({ children }: { children: ReactNode }) {
  const { pending } = useLinkStatus();
  return pending ? <Spinner className="h-5 w-5" /> : <>{children}</>;
}

// ---------- connection banner ----------
export function NetworkStatus() {
  const t = useT();
  const online = useOnline();
  const was = useRef(true);
  useEffect(() => {
    if ('serviceWorker' in navigator && process.env.NODE_ENV === 'production') {
      navigator.serviceWorker.register('/sw.js').catch((e) => console.error('Service worker registration failed', e));
    }
  }, []);
  useEffect(() => {
    if (online && !was.current) toast.success(t('common.backOnline'));
    was.current = online;
  }, [online, t]);
  if (online) return null;
  return (
    <div role="status" className="top-safe sticky top-0 z-50 flex items-center justify-center gap-2 bg-saffron-500 px-4 py-2 text-center text-sm font-semibold text-brand-900">
      <Icon name="wifiOff" className="h-5 w-5 shrink-0" /> {t('common.offlineBanner')}
    </div>
  );
}

/**
 * Wraps a list/table body: the row the user taps gets `data-selected` and stays highlighted, also after coming back
 * (remembered per page in sessionStorage). A table row with `data-href` opens that link when tapped anywhere.
 */
export function RowHighlight({ as: Tag, className, children }: { as: 'tbody' | 'ul'; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const router = useRouter();
  const key = `row-selected:${usePathname()}`;
  const mark = (id: string | null) => {
    ref.current?.querySelectorAll('[data-row]').forEach((el) => el.toggleAttribute('data-selected', el.getAttribute('data-row') === id));
  };
  useEffect(() => { mark(sessionStorage.getItem(key)); }); // re-apply after every render (rows can change with filters)
  return (
    <Tag ref={ref as never} className={className} onClick={(e: React.MouseEvent) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('[data-row]');
      if (!row) return;
      const id = row.getAttribute('data-row');
      sessionStorage.setItem(key, id ?? '');
      mark(id);
      const href = row.getAttribute('data-href');
      if (href && !(e.target as HTMLElement).closest('a,button,input,select,textarea')) router.push(href);
    }}>{children}</Tag>
  );
}

/** Prints the page (navigation is hidden by print styles). */
/** Opens the print dialog once, after fonts and images (logo) have loaded. */
export function AutoPrint() {
  useEffect(() => {
    let cancelled = false;
    (async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map((img) => (img.complete ? null : new Promise((r) => { img.onload = img.onerror = r; }))));
      if (!cancelled) window.print();
    })();
    return () => { cancelled = true; };
  }, []);
  return null;
}

export function PrintButton({ label }: { label?: string }) {
  const t = useT();
  return (
    <button type="button" onClick={() => window.print()} className={buttonClass('secondary')}>
      <Icon name="receipt" className="h-5 w-5" />{label ?? t('common.printPdf')}
    </button>
  );
}
