'use client';
// One form engine for all master-data screens. Sections + fields are plain data, so every form gets
// the same large inputs, error display, sticky values, conditional fields and offline-safe submit.
import { useActionState, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { FormState } from '@/lib/forms';
import { autoFactor, fmtQty, type Unit } from '@/lib/units';
import { useT } from '@/lib/i18n/client';
import { SubmitButton, toast } from './client';
import { Alert, FieldError, cx, inputClass } from './ui';

export type Option = { value: string; label: string };
export type FieldDef = {
  name: string;
  label: string;
  type?: 'text' | 'email' | 'tel' | 'number' | 'date' | 'textarea' | 'select' | 'checkbox' | 'factor';
  options?: Option[];
  required?: boolean;
  hint?: string;
  placeholder?: string;
  inputMode?: 'text' | 'numeric' | 'decimal' | 'tel' | 'email';
  step?: string;
  min?: number;
  wide?: boolean;
  suggestions?: string[];
  uppercase?: boolean;
  scan?: boolean;
  autoComplete?: string;
  showIf?: { field: string; in?: string[]; notIn?: string[] };
  /** type 'factor': "1 <unit> = ? <stock unit>" */
  unitField?: string;
  stockField?: string;
};
export type Section = { title: string; description?: string; fields: FieldDef[] };
type Values = Record<string, string | boolean | null | undefined>;

const inputCls = inputClass;

export function ActionForm({ action, sections, values = {}, hidden = {}, submitLabel, readOnly, units = [], footer }: {
  action: (s: FormState, fd: FormData) => Promise<FormState>;
  sections: Section[];
  values?: Values;
  hidden?: Record<string, string>;
  submitLabel: string;
  readOnly?: boolean;
  units?: Unit[];
  footer?: ReactNode;
}) {
  const [state, formAction] = useActionState(action, undefined);
  const formRef = useRef<HTMLFormElement>(null);
  // Feedback after every save attempt: toast, then jump to the first field that needs fixing.
  useEffect(() => {
    if (!state) return;
    if (state.ok) toast.success(state.ok);
    if (state.error) {
      toast.error(state.error);
      const bad = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
      if (bad) { bad.scrollIntoView({ behavior: 'smooth', block: 'center' }); bad.focus({ preventScroll: true }); }
    }
  }, [state]);
  // After a failed submit, show what the user sent. An unticked checkbox is absent from the form data.
  const checkboxes = sections.flatMap((s) => s.fields).filter((f) => f.type === 'checkbox').map((f) => f.name);
  const initial: Values = state?.values
    ? { ...values, ...Object.fromEntries(checkboxes.map((k) => [k, false])), ...state.values }
    : values;
  const [live, setLive] = useState<Values>(initial);
  const err = state?.fieldErrors ?? {};
  const str = (v: unknown) => (v === null || v === undefined || typeof v === 'boolean' ? '' : String(v));

  const visible = (f: FieldDef) => {
    if (!f.showIf) return true;
    const raw = live[f.showIf.field];
    const v = typeof raw === 'boolean' ? String(raw) : raw === 'on' ? 'true' : str(raw);
    return (!f.showIf.in || f.showIf.in.includes(v)) && (!f.showIf.notIn || !f.showIf.notIn.includes(v));
  };

  return (
    <form ref={formRef} action={formAction} noValidate className="space-y-5"
      onChange={(e) => {
        const t = e.target as unknown as HTMLInputElement;
        if (t.name) setLive((p) => ({ ...p, [t.name]: t.type === 'checkbox' ? t.checked : t.value }));
      }}>
      {state?.error && <Alert>{state.error}</Alert>}
      {/* Errors for fields that are not on screen (hidden by a condition) would otherwise be invisible. */}
      {(() => {
        const shown = new Set(sections.flatMap((s) => s.fields).filter(visible).map((f) => f.name));
        const hiddenErr = Object.entries(err).filter(([k]) => !shown.has(k)).flatMap(([, v]) => v);
        return hiddenErr.length ? <Alert>{hiddenErr.join(' ')}</Alert> : null;
      })()}
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <fieldset disabled={readOnly} className="space-y-5">
        {sections.map((s) => (
          <section key={s.title} className="rounded-2xl border border-line bg-white p-4 shadow-card sm:p-5">
            <h2 className="font-display text-lg font-bold text-brand-800">{s.title}</h2>
            {s.description && <p className="mt-0.5 text-sm text-muted">{s.description}</p>}
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              {s.fields.filter(visible).map((f) => (
                <FieldView key={f.name} f={f} value={initial[f.name]} error={err[f.name]} live={live} units={units} />
              ))}
            </div>
          </section>
        ))}
      </fieldset>
      {footer}
      {!readOnly && (
        <div className="form-actions">
          <SubmitButton full>{submitLabel}</SubmitButton>
        </div>
      )}
    </form>
  );
}

function FieldView({ f, value, error, live, units }: {
  f: FieldDef; value: Values[string]; error?: string[]; live: Values; units: Unit[];
}) {
  const t = useT();
  const id = `f-${f.name}-${useId()}`;
  const ref = useRef<HTMLInputElement>(null);
  const def = value === null || value === undefined ? '' : String(value);
  const wrap = (control: ReactNode, labelFor = true) => (
    <div className={cx(f.wide && 'sm:col-span-2')}>
      {labelFor ? <label htmlFor={id} className="mb-1.5 block font-semibold">{f.label}{f.required && <span className="text-red-600"> *</span>}</label>
        : <p className="mb-1.5 font-semibold">{f.label}</p>}
      {control}
      {f.hint && !error?.length && <p className="mt-1 text-sm text-muted">{f.hint}</p>}
      <FieldError error={error} />
    </div>
  );

  if (f.type === 'checkbox') {
    return (
      <div className={cx('flex flex-col', f.wide && 'sm:col-span-2')}>
        <label className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border border-stone-200 px-3 transition hover:bg-brand-50/50 has-[:checked]:border-brand-300 has-[:checked]:bg-brand-50">
          <input type="checkbox" name={f.name} defaultChecked={value === true || value === 'on' || value === 'true'} className="h-6 w-6 shrink-0 accent-brand-700" />
          <span className="font-semibold">{f.label}</span>
        </label>
        {f.hint && <p className="text-sm text-muted">{f.hint}</p>}
      </div>
    );
  }

  if (f.type === 'factor') {
    const unit = units.find((u) => u.id === live[f.unitField!]);
    const stock = units.find((u) => u.id === live[f.stockField!]);
    if (!unit || !stock || unit.id === stock.id) return null;
    const auto = autoFactor(unit, stock);
    if (auto !== null) {
      return wrap(<p className="rounded-xl bg-brand-50 px-4 py-3 text-brand-800">1 {unit.name} = {fmtQty(auto)} {stock.name} <span className="text-muted">{t('ui.automatic')}</span></p>, false);
    }
    return wrap(
      <div className="flex flex-wrap items-center gap-2">
        <span className="shrink-0">1 {unit.name} =</span>
        <input id={id} name={f.name} type="number" inputMode="decimal" min={0} step="any" required defaultValue={def}
          aria-invalid={!!error?.length} className={inputCls(!!error?.length)} />
        <span className="shrink-0">{stock.name}</span>
      </div>,
    );
  }

  if (f.type === 'select') {
    return wrap(
      // key: React never re-applies a select's defaultValue, so remount it when the sticky value changes after a failed submit.
      <select key={def} id={id} name={f.name} defaultValue={def} required={f.required} aria-invalid={!!error?.length} className={inputCls(!!error?.length)}>
        {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>,
    );
  }

  if (f.type === 'textarea') {
    return wrap(<textarea id={id} name={f.name} defaultValue={def} rows={3} placeholder={f.placeholder}
      className={cx(inputCls(!!error?.length), 'min-h-24')} />);
  }

  const listId = f.suggestions ? `${id}-list` : undefined;
  return wrap(
    <div className="flex gap-2">
      <input ref={ref} id={id} name={f.name} type={f.type ?? 'text'} defaultValue={def} required={f.required}
        inputMode={f.inputMode} step={f.step} min={f.min} placeholder={f.placeholder} list={listId} autoComplete={f.autoComplete ?? 'off'}
        aria-invalid={!!error?.length}
        onInput={f.uppercase ? (e) => { const t = e.currentTarget; const p = t.selectionStart; t.value = t.value.toUpperCase(); t.setSelectionRange(p, p); } : undefined}
        className={cx(inputCls(!!error?.length), f.uppercase && 'uppercase')} />
      {f.scan && <ScanButton onCode={(c) => { if (ref.current) { ref.current.value = c; ref.current.dispatchEvent(new Event('input', { bubbles: true })); } }} />}
      {listId && <datalist id={listId}>{f.suggestions!.map((s) => <option key={s} value={s} />)}</datalist>}
    </div>,
  );
}

type Detector = { detect: (src: HTMLVideoElement) => Promise<{ rawValue: string }[]> };
declare global { interface Window { BarcodeDetector?: new (o?: { formats?: string[] }) => Detector } }

/** Camera barcode scanner where the browser supports BarcodeDetector (Chrome/Edge on Android, desktop). */
export function ScanButton({ onCode }: { onCode: (code: string) => void }) {
  const t = useT();
  const [supported, setSupported] = useState(false);
  const [open, setOpen] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  // Feature detection must run after hydration (server has no window).
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setSupported(typeof window !== 'undefined' && !!window.BarcodeDetector), []);

  useEffect(() => {
    if (!open) return;
    let stream: MediaStream | undefined, stop = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (!video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        const detector = new window.BarcodeDetector!();
        while (!stop) {
          const [hit] = await detector.detect(video.current).catch(() => []);
          if (hit?.rawValue) { onCode(hit.rawValue); setOpen(false); return; }
          await new Promise((r) => setTimeout(r, 250));
        }
      } catch (e) {
        console.error('Camera unavailable', e);
        alert(t('ui.noCamera'));
        setOpen(false);
      }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, [open, onCode, t]);

  if (!supported) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="min-h-12 shrink-0 rounded-xl border border-brand-300 bg-brand-50 px-4 font-semibold text-brand-700 active:scale-95">{t('ui.scan')}</button>
      {open && (
        <div role="dialog" aria-label={t('ui.scanBarcode')} className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-black/90 p-4">
          <video ref={video} playsInline muted className="w-full max-w-md rounded-xl" />
          <p className="text-white">{t('ui.pointCamera')}</p>
          <button type="button" onClick={() => setOpen(false)} className="min-h-12 rounded-xl bg-white px-6 font-semibold">{t('common.cancel')}</button>
        </div>
      )}
    </>
  );
}
