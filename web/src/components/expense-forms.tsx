'use client';
// Add an expense, phone first: place, amount, category, who was paid, bill photo. The server re-checks everything.
import { useActionState, useEffect, useState } from 'react';
import type { FormState } from '@/lib/forms';
import { useT } from '@/lib/i18n/client';
import { SubmitButton, toast } from './client';
import { Alert, cx, inputClass } from './ui';

type Opt = { value: string; label: string };
const Label = ({ htmlFor, children, req }: { htmlFor: string; children: React.ReactNode; req?: boolean }) =>
  <label htmlFor={htmlFor} className="mb-1.5 block font-semibold">{children}{req && <span className="text-red-600"> *</span>}</label>;

/** One-button form (e.g. stop a monthly expense) with a confirm step. */
export function ConfirmButton({ action, hidden, label, confirm }: {
  action: (s: FormState, fd: FormData) => Promise<FormState>; hidden: Record<string, string>; label: string; confirm: string;
}) {
  const [state, formAction] = useActionState(action, undefined);
  useEffect(() => { if (state?.error) toast.error(state.error); }, [state]);
  return (
    <form action={formAction}>
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <SubmitButton variant="secondary" confirm={confirm} confirmLabel={label}>{label}</SubmitButton>
    </form>
  );
}

/** Rename one expense category in place. */
export function RenameForm({ action, id, name }: { action: (s: FormState, fd: FormData) => Promise<FormState>; id: string; name: string }) {
  const t = useT();
  const [state, formAction] = useActionState(action, undefined);
  useEffect(() => { if (state?.error) toast.error(state.error); if (state?.ok) toast.success(state.ok); }, [state]);
  return (
    <form action={formAction} className="flex min-w-[12rem] flex-1 flex-wrap items-center gap-2">
      <input type="hidden" name="id" value={id} />
      <div className="min-w-[10rem] flex-1">
        <input key={name} name="name" defaultValue={name} maxLength={60} aria-label={t('finance.exp.nameOf', { name })} className={inputClass()} />
      </div>
      <SubmitButton variant="secondary">{t('finance.exp.rename')}</SubmitButton>
    </form>
  );
}

export function ExpenseForm({ action, idemKey, locations, categories, methods, today, autoApproveBelow }: {
  action: (s: FormState, fd: FormData) => Promise<FormState>; idemKey: string; locations: Opt[]; categories: Opt[]; methods: Opt[]; today: string; autoApproveBelow: number;
}) {
  const t = useT();
  const [state, formAction] = useActionState(action, undefined);
  const v = state?.values ?? {};
  const [amt, setAmt] = useState(v.amount ?? '');
  useEffect(() => { if (state?.error) toast.error(state.error); }, [state]);
  const dup = state?.data?.duplicate;
  return (
    <form action={formAction} noValidate className="space-y-4" encType="multipart/form-data">
      <input type="hidden" name="key" value={idemKey} />
      {state?.error && <Alert tone={dup ? 'amber' : 'red'} title={dup ? t('finance.exp.alreadyEntered') : t('finance.exp.notSaved')}>{state.error}</Alert>}
      <section className="rounded-2xl border border-line bg-white p-4 shadow-card sm:p-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div><Label htmlFor="location" req>{t('finance.exp.col.place')}</Label>
            <select id="location" name="location" defaultValue={v.location ?? locations[0]?.value} key={v.location} className={inputClass()}>
              {locations.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select></div>
          <div><Label htmlFor="date" req>{t('common.date')}</Label>
            <input id="date" name="date" type="date" max={today} defaultValue={v.date ?? today} className={inputClass()} /></div>
          <div><Label htmlFor="amount" req>{t('finance.exp.amountPaidRs')}</Label>
            <input id="amount" name="amount" type="number" inputMode="decimal" min={0} step="0.01" value={amt} onChange={(e) => setAmt(e.target.value)}
              className={cx(inputClass(), 'text-lg font-semibold')} placeholder="0" />
            {autoApproveBelow > 0 && <p className="mt-1 text-sm text-muted">{Number(amt) > 0 && Number(amt) < autoApproveBelow ? t('finance.exp.autoApproved') : t('finance.exp.autoBelowHint', { amount: autoApproveBelow.toLocaleString('en-IN') })}</p>}</div>
          <div><Label htmlFor="gst">{t('finance.exp.gstInsideAmountRs')}</Label>
            <input id="gst" name="gst" type="number" inputMode="decimal" min={0} step="0.01" defaultValue={v.gst} className={inputClass()} placeholder={t('finance.exp.noGstBill')} /></div>
          <div className="sm:col-span-2"><p className="mb-1.5 font-semibold">{t('finance.exp.col.category')} <span className="text-red-600">*</span></p>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t('finance.exp.col.category')}>
              {categories.map((c) => (
                <label key={c.value} className="inline-flex min-h-11 cursor-pointer items-center rounded-full border border-line bg-white px-4 font-semibold text-brand-800 has-[:checked]:border-brand-700 has-[:checked]:bg-brand-700 has-[:checked]:text-white">
                  <input type="radio" name="categoryId" value={c.value} defaultChecked={v.categoryId === c.value} className="sr-only" />{c.label}
                </label>
              ))}
            </div></div>
          <div><Label htmlFor="paidTo" req>{t('finance.exp.col.paidTo')}</Label>
            <input id="paidTo" name="paidTo" maxLength={120} defaultValue={v.paidTo} className={inputClass()} placeholder={t('finance.exp.paidToPlaceholder')} /></div>
          <div><Label htmlFor="method" req>{t('finance.exp.paidBy')}</Label>
            <select id="method" name="method" defaultValue={v.method ?? 'cash'} key={v.method} className={inputClass()}>
              {methods.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select></div>
          <div><Label htmlFor="reference">{t('finance.exp.refNo')}</Label>
            <input id="reference" name="reference" maxLength={60} defaultValue={v.reference} className={inputClass()} placeholder={t('finance.exp.optional')} /></div>
          <div><Label htmlFor="bill">{t('finance.exp.billPhoto')}</Label>
            <input id="bill" name="bill" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" capture="environment"
              className="block w-full rounded-xl border border-dashed border-stone-300 bg-white p-3 text-sm file:mr-3 file:rounded-full file:border-0 file:bg-brand-50 file:px-4 file:py-2 file:font-semibold file:text-brand-700"
              onChange={(e) => { const f = e.target.files?.[0]; if (f && f.size > 4 * 1024 * 1024) { toast.warning(t('finance.exp.photoTooBig')); e.target.value = ''; } }} /></div>
          <div className="sm:col-span-2"><Label htmlFor="notes">{t('finance.exp.note')}</Label>
            <textarea id="notes" name="notes" rows={2} maxLength={1000} defaultValue={v.notes} className={cx(inputClass(), 'min-h-16')} placeholder={t('finance.exp.optional')} /></div>
          {dup && (
            <label className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border border-saffron-300 bg-saffron-50 px-3 sm:col-span-2">
              <input type="checkbox" name="confirmDuplicate" className="h-6 w-6 shrink-0 accent-brand-700" />
              <span className="font-semibold">{t('finance.exp.differentExpense', { number: String(dup) })}</span>
            </label>
          )}
        </div>
      </section>
      {state?.error && <p className="text-sm text-muted">{t('finance.exp.chooseBillAgain')}</p>}
      <div className="form-actions"><SubmitButton full variant="accent">{t('finance.exp.saveExpense')}</SubmitButton></div>
    </form>
  );
}
