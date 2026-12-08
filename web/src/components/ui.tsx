// UI primitives in the Iscon brand. Large touch targets (min 48px), readable text, simple labels.
// Server-safe: the only hook is useId (works in server and client components); client pieces live in client.tsx / feedback.tsx.
import Link from 'next/link';
import { useId, type ComponentProps, type ReactNode } from 'react';
import { dateLocale, type Locale } from '@/lib/i18n';
import { T } from '@/lib/i18n/client';
import { Icon, type IconName } from './icon';

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(' ');
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('rounded-2xl border border-line bg-white p-4 shadow-card sm:p-5', className)}>{children}</div>;
}

export function PageHeader({ title, subtitle, action, icon, back }: { title: string; subtitle?: ReactNode; action?: ReactNode; icon?: IconName; back?: ReactNode }) {
  return (
    <div className="mb-5 flex animate-fade-up flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
      <div className="flex min-w-0 items-center gap-3">
        {back}
        {icon && !back && (
          <span className="hidden h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-brand-700 text-saffron-400 shadow-card sm:flex">
            <Icon name={icon} />
          </span>
        )}
        <div className="min-w-0">
          <h1 className="text-[1.65rem] font-extrabold leading-tight text-brand-800 [overflow-wrap:anywhere] sm:text-3xl">{title}</h1>
          {subtitle && <p className="mt-0.5 text-muted [overflow-wrap:anywhere]">{subtitle}</p>}
        </div>
      </div>
      {action && <div className="flex shrink-0 flex-wrap gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">{action}</div>}
    </div>
  );
}

const btn = {
  primary: 'bg-brand-700 text-white shadow-card hover:bg-brand-800 hover:shadow-lift disabled:bg-stone-300 disabled:text-stone-600 disabled:shadow-none',
  accent: 'bg-saffron-500 text-brand-900 shadow-card hover:bg-saffron-400 hover:shadow-lift disabled:bg-stone-300 disabled:text-stone-600 disabled:shadow-none',
  secondary: 'border border-line bg-white text-brand-800 hover:border-brand-300 hover:bg-brand-50 disabled:text-stone-400',
  ghost: 'text-brand-700 hover:bg-brand-50 disabled:text-stone-400',
  danger: 'bg-red-700 text-white shadow-card hover:bg-red-800 disabled:bg-stone-300 disabled:text-stone-600 disabled:shadow-none',
};
export type ButtonVariant = keyof typeof btn;
export const buttonClass = (variant: ButtonVariant = 'primary', full = false) =>
  cx('inline-flex min-h-12 select-none items-center justify-center gap-2 rounded-full px-5 py-2.5 text-center font-semibold leading-tight',
    'transition-[transform,background-color,box-shadow,color] duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:active:scale-100',
    btn[variant], full && 'w-full');

export function LinkButton({ href, children, variant = 'primary', icon }: { href: string; children: ReactNode; variant?: ButtonVariant; icon?: IconName }) {
  return <Link href={href} className={buttonClass(variant)}>{icon && <Icon name={icon} className="h-5 w-5" />}{children}</Link>;
}

export const inputClass = (err?: boolean) =>
  cx('block min-h-12 w-full rounded-xl border bg-white px-4 py-2.5 text-ink outline-none transition placeholder:text-stone-400',
    'focus:border-brand-500 focus:ring-4 focus:ring-brand-500/15 disabled:bg-stone-100 disabled:text-stone-600',
    err ? 'border-red-500 bg-red-50/40 focus:border-red-600 focus:ring-red-500/15' : 'border-stone-300');

export function FieldError({ id, error }: { id?: string; error?: string[] }) {
  if (!error?.length) return null;
  return (
    <p id={id} role="alert" className="mt-1.5 flex animate-fade-up items-start gap-1.5 text-sm font-medium text-red-700">
      <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />{error.join(' ')}
    </p>
  );
}

type FieldProps = Omit<ComponentProps<'input'>, 'name'> & {
  label: string; name: string; error?: string[]; hint?: string;
};
export function Field({ label, name, error, hint, className, ...input }: FieldProps) {
  const id = `f-${name}-${useId()}`; // unique: two forms on one page may both have a "reason" field
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 block font-semibold text-ink">{label}{input.required && <span className="text-red-600"> *</span>}</label>
      <input
        id={id} name={name} aria-invalid={!!error?.length} aria-describedby={error?.length ? `${id}-err` : hint ? `${id}-hint` : undefined}
        className={inputClass(!!error?.length)} {...input}
      />
      {hint && !error?.length && <p id={`${id}-hint`} className="mt-1 text-sm text-muted">{hint}</p>}
      <FieldError id={`${id}-err`} error={error} />
    </div>
  );
}

type SelectProps = Omit<ComponentProps<'select'>, 'name'> & {
  label: string; name: string; options: { value: string; label: string }[]; error?: string[];
};
export function SelectField({ label, name, options, error, className, ...rest }: SelectProps) {
  const id = `f-${name}-${useId()}`; // unique: two forms on one page may both have a "reason" field
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 block font-semibold text-ink">{label}{rest.required && <span className="text-red-600"> *</span>}</label>
      <select id={id} name={name} aria-invalid={!!error?.length} className={inputClass(!!error?.length)} {...rest}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <FieldError error={error} />
    </div>
  );
}

const tones = {
  green: 'bg-emerald-50 text-emerald-800 ring-emerald-600/20',
  red: 'bg-red-50 text-red-800 ring-red-600/20',
  amber: 'bg-saffron-50 text-saffron-700 ring-saffron-500/30',
  blue: 'bg-sky-50 text-sky-800 ring-sky-600/20',
  gray: 'bg-stone-100 text-stone-700 ring-stone-500/20',
};
const dots = { green: 'bg-emerald-500', red: 'bg-red-500', amber: 'bg-saffron-500', blue: 'bg-sky-500', gray: 'bg-stone-400' };
export type Tone = keyof typeof tones;
export function Badge({ tone = 'gray', children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={cx('inline-flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-sm font-semibold ring-1 ring-inset', tones[tone])}>
      <span className={cx('h-1.5 w-1.5 shrink-0 rounded-full', dots[tone])} aria-hidden="true" />{children}
    </span>
  );
}

const alertTone = {
  red: { c: 'border-red-200 bg-red-50 text-red-900', i: 'alert' as IconName, ic: 'text-red-600' },
  green: { c: 'border-emerald-200 bg-emerald-50 text-emerald-900', i: 'check' as IconName, ic: 'text-emerald-600' },
  amber: { c: 'border-saffron-200 bg-saffron-50 text-saffron-700', i: 'alert' as IconName, ic: 'text-saffron-600' },
  blue: { c: 'border-sky-200 bg-sky-50 text-sky-900', i: 'info' as IconName, ic: 'text-sky-600' },
};
export function Alert({ tone = 'red', title, children }: { tone?: keyof typeof alertTone; title?: string; children?: ReactNode }) {
  const t = alertTone[tone];
  return (
    <div role={tone === 'red' ? 'alert' : 'status'} className={cx('flex animate-fade-up items-start gap-3 rounded-2xl border px-4 py-3', t.c)}>
      <Icon name={t.i} className={cx('mt-0.5 h-5 w-5 shrink-0', t.ic)} />
      <div className="min-w-0 [overflow-wrap:anywhere]">{title && <p className="font-semibold">{title}</p>}{children}</div>
    </div>
  );
}

const statTone = {
  brand: 'bg-brand-50 text-brand-700', saffron: 'bg-saffron-50 text-saffron-600', red: 'bg-red-50 text-red-600',
  green: 'bg-emerald-50 text-emerald-700', blue: 'bg-sky-50 text-sky-700',
};
export function StatTile({ label, value, href, hint, icon, tone = 'brand' }: {
  label: string; value: ReactNode; href?: string; hint?: ReactNode; icon?: IconName; tone?: keyof typeof statTone;
}) {
  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        {/* Long words ("investigations") hyphenate instead of pushing the icon out on 320px phones. */}
        <p className="min-w-0 hyphens-auto text-sm font-semibold text-muted">{label}</p>
        {icon && <span className={cx('flex h-7 w-7 shrink-0 items-center justify-center rounded-lg min-[400px]:h-9 min-[400px]:w-9 min-[400px]:rounded-xl', statTone[tone])}><Icon name={icon} className="h-4 w-4 min-[400px]:h-5 min-[400px]:w-5" /></span>}
      </div>
      <p className={cx('mt-1 font-display font-extrabold tabular-nums text-brand-800 [overflow-wrap:anywhere]', typeof value === 'number' ? 'text-2xl min-[400px]:text-3xl' : 'text-xl min-[400px]:text-2xl')}>{value}</p>
      {hint && <p className="mt-0.5 text-sm text-muted">{hint}</p>}
    </>
  );
  const cls = 'block h-full rounded-2xl border border-line bg-white p-4 shadow-card';
  return href
    ? <Link href={href} className={cx(cls, 'transition hover:-translate-y-0.5 hover:border-brand-300 hover:shadow-lift active:scale-[0.98]')}>{body}</Link>
    : <div className={cls}>{body}</div>;
}

/** A dashboard figure whose module is not built yet. Never shows a fake number. */
export function PendingTile({ label, phase }: { label: string; phase: number }) {
  return (
    <div className="h-full rounded-2xl border border-dashed border-stone-300 bg-white/60 p-4">
      <p className="text-sm font-semibold text-muted">{label}</p>
      <p className="mt-1 text-lg font-semibold text-stone-400"><T k="ui.notAvailableYet" /></p>
      <p className="mt-0.5 inline-flex items-center gap-1.5 text-sm text-muted"><Icon name="clock" className="h-4 w-4" /><T k="common.comingInPhase" v={{ phase }} /></p>
    </div>
  );
}

export function EmptyState({ title, children, icon = 'box', action }: { title: ReactNode; children?: ReactNode; icon?: IconName; action?: ReactNode }) {
  return (
    <div className="flex animate-fade-up flex-col items-center rounded-2xl border border-dashed border-brand-200 bg-white px-5 py-10 text-center">
      <span className="flex h-16 w-16 items-center justify-center rounded-full bg-brand-50 text-brand-500"><Icon name={icon} className="h-8 w-8" /></span>
      <p className="mt-3 font-display text-lg font-bold text-brand-800">{title}</p>
      {children && <div className="mt-1 max-w-sm text-muted">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/** Small section heading used inside pages. */
export function SectionTitle({ children, action, id }: { children: ReactNode; action?: ReactNode; id?: string }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-3">
      <h2 id={id} className="font-display text-lg font-bold text-brand-800">{children}</h2>
      {action}
    </div>
  );
}

export function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    // A round back button beside the page title (inside PageHeader), not a row of its own.
    <Link href={href} className="flex h-11 w-11 shrink-0 items-center justify-center self-start rounded-full border border-line bg-white text-brand-700 shadow-card transition hover:bg-brand-50 active:scale-95 print:hidden sm:self-center">
      <Icon name="back" className="h-5 w-5" /><span className="sr-only"><T k="common.back" />: {children}</span>
    </Link>
  );
}

// ---------- loading ----------
/** Brand loader: a puri with a saffron arc circling it. */
export function Spinner({ className = 'h-5 w-5', label }: { className?: string; label?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" strokeOpacity=".2" strokeWidth="2.5" />
      <path d="M12 2.5a9.5 9.5 0 0 1 9.5 9.5" fill="none" stroke="#f2951b" strokeWidth="2.5" strokeLinecap="round" className="origin-center animate-spin" />
      <circle cx="12" cy="12" r="4" fill="#f2951b" className="puri-bob" />
    </svg>
  );
}

export function LogoMark({ className = 'h-10 w-10' }: { className?: string }) {
  return (
    <svg viewBox="0 0 100 100" className={className} aria-hidden="true">
      <circle cx="50" cy="50" r="50" fill="#0e3b2c" />
      <circle cx="50" cy="50" r="44.5" fill="none" stroke="#f2951b" strokeWidth="2.5" />
      <path d="M27 64c0-9 10.3-16 23-16s23 7 23 16-10.3 18-23 18-23-9-23-18Z" fill="#f2951b" />
      <path d="M31 67c3 7 10 11 18 12" stroke="#fbf5e9" strokeWidth="2.4" strokeLinecap="round" fill="none" opacity=".55" />
      <ellipse cx="50" cy="58" rx="9.5" ry="3.6" fill="#5a2f05" /><ellipse cx="50" cy="58.6" rx="7.2" ry="2.3" fill="#9bd3b4" />
      <path d="M33 26a9 9 0 0 1 10-7 13 13 0 0 1 14 0 9 9 0 0 1 10 7 9 9 0 0 1-1 17H34a9 9 0 0 1-1-17Z" fill="#fff" />
      <rect x="34" y="40" width="32" height="8" rx="2" fill="#fff" />
      <path d="M73 60c6-6 13-6 17-3-4 6-11 7-17 3Z" fill="#2f7a4f" />
    </svg>
  );
}

/** Full-area loader: logo with a spinning saffron ring (same as the website splash). */
export function PageLoader({ label = <T k="common.loading" /> }: { label?: ReactNode }) {
  return (
    <div role="status" aria-live="polite" className="flex min-h-[50dvh] flex-col items-center justify-center gap-4">
      <div className="relative h-24 w-24">
        <svg viewBox="0 0 112 112" className="absolute inset-0 h-full w-full animate-spin [animation-duration:1.1s]" aria-hidden="true">
          <circle cx="56" cy="56" r="53" fill="none" stroke="#0e3b2c" strokeOpacity=".1" strokeWidth="3" />
          <path d="M56 3a53 53 0 0 1 53 53" fill="none" stroke="#f2951b" strokeWidth="3" strokeLinecap="round" />
        </svg>
        <LogoMark className="puri-bob absolute inset-3 h-18 w-18" />
      </div>
      <p className="text-sm font-semibold tracking-[0.2em] text-brand-600 uppercase">{label}</p>
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cx('skeleton', className)} aria-hidden="true" />;
}

/** Page placeholder while a screen loads: header, optional stat tiles, then list rows or a form. */
export function PageSkeleton({ stats = 0, rows = 6, form = false }: { stats?: number; rows?: number; form?: boolean }) {
  return (
    <div role="status" className="space-y-5">
      <span className="sr-only"><T k="common.loading" /></span>
      <div className="space-y-2"><Skeleton className="h-8 w-48 sm:w-64" /><Skeleton className="h-4 w-36" /></div>
      {stats > 0 && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: stats }, (_, i) => (
            <div key={i} className="rounded-2xl border border-line bg-white p-4 shadow-card">
              <div className="flex justify-between"><Skeleton className="h-4 w-24" /><Skeleton className="h-9 w-9" /></div>
              <Skeleton className="mt-3 h-8 w-20" />
            </div>
          ))}
        </div>
      )}
      {form ? (
        <div className="space-y-4 rounded-2xl border border-line bg-white p-5 shadow-card">
          <Skeleton className="h-6 w-40" />
          <div className="grid gap-4 sm:grid-cols-2">
            {Array.from({ length: 6 }, (_, i) => <div key={i} className="space-y-2"><Skeleton className="h-4 w-28" /><Skeleton className="h-12 w-full" /></div>)}
          </div>
        </div>
      ) : (
        <>
          <Skeleton className="h-12 w-full rounded-full" />
          <div className="space-y-3">
            {Array.from({ length: rows }, (_, i) => (
              <div key={i} className="flex items-center gap-3 rounded-2xl border border-line bg-white p-4 shadow-card">
                <Skeleton className="h-10 w-10 shrink-0 rounded-full" />
                <div className="flex-1 space-y-2"><Skeleton className="h-4 w-2/3" /><Skeleton className="h-3 w-1/3" /></div>
                <Skeleton className="h-6 w-16 rounded-full" />
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ---------- formatting ----------
export const inr = (n: number | string) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(Number(n));
/** Rupees with paise, for bills and payments. */
export const inr2 = (n: number | string) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(n));
/** Pass `t.locale` for month names in Hindi / Gujarati (digits stay Latin). */
export const fmtDate = (d: Date | string | null, locale: Locale = 'en') =>
  d ? new Intl.DateTimeFormat(dateLocale(locale), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date(d)) : '—';
export const fmtDateTime = (d: Date | string | null, locale: Locale = 'en') =>
  d ? new Intl.DateTimeFormat(dateLocale(locale), { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }).format(new Date(d)) : '—';
