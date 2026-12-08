'use client';
// Franchise forms, phone first: place an order from the price list, approve / pack / receive it line by line,
// and report a payment. The server re-checks every number.
import { useActionState, useEffect, useState } from 'react';
import type { OrderItem } from '@/lib/franchise';
import type { FormState } from '@/lib/forms';
import { useT } from '@/lib/i18n/client';
import { computeTotals } from '@/lib/purchasing';
import { fmtQty } from '@/lib/units';
import { SubmitButton, toast } from './client';
import { Icon } from './icon';
import { ItemPicker } from './stock-forms';
import { Alert, EmptyState, cx, inputClass } from './ui';

type Action = (s: FormState, fd: FormData) => Promise<FormState>;
const money = (n: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
const today = () => new Date().toISOString().slice(0, 10);
let seq = 0;
const uid = () => `f${++seq}`;

function useFeedback(state: FormState) {
  useEffect(() => { if (state?.error) toast.error(state.error); else if (state?.ok) toast.success(state.ok); }, [state]);
}
const Label = ({ htmlFor, children, req }: { htmlFor: string; children: React.ReactNode; req?: boolean }) =>
  <label htmlFor={htmlFor} className="mb-1.5 block font-semibold">{children}{req && <span className="text-red-600"> *</span>}</label>;
const Panel = ({ children }: { children: React.ReactNode }) => <section className="rounded-2xl border border-line bg-white p-4 shadow-card sm:p-5">{children}</section>;
const Sticky = ({ children }: { children: React.ReactNode }) =>
  <div className="form-actions space-y-2">{children}</div>;

export type OutletOption = { id: string; name: string; dues: number; overdue: number; creditLimit: number | null; taxType: 'intra' | 'inter' };

// ---------- place an order ----------
export function OrderForm({ action, idemKey, outlets, catalog, outletId: initialOutlet, inclusive = false, initial = [] }: {
  action: Action; idemKey: string; outlets: OutletOption[]; catalog: OrderItem[]; outletId?: string; inclusive?: boolean;
  /** Pre-filled cart (e.g. a reorder suggestion); items must be in `catalog`. */
  initial?: { productId: string; unitId: string; qty: string }[];
}) {
  const t = useT();
  const [state, formAction] = useActionState(action, undefined);
  useFeedback(state);
  const [outletId, setOutletId] = useState(initialOutlet || outlets[0]?.id || '');
  const [lines, setLines] = useState<{ uid: string; productId: string; unitId: string; qty: string }[]>(() => initial.map((l) => ({ ...l, uid: uid() })));
  const [picking, setPicking] = useState(false);
  const [tried, setTried] = useState(false);
  const outlet = outlets.find((o) => o.id === outletId);
  const byId = new Map(catalog.map((c) => [c.id, c]));
  const rows = lines.map((l) => { const p = byId.get(l.productId)!; const u = p.units.find((x) => x.id === l.unitId)!; return { ...l, p, u, rate: p.rate * u.factor }; });
  const totals = computeTotals(rows.map((r) => ({ qty: Number(r.qty) || 0, rate: r.rate, gstRate: r.p.gstRate })), outlet?.taxType ?? 'intra', 0, 0, inclusive);
  const after = (outlet?.dues ?? 0) + totals.total;
  const overLimit = outlet?.creditLimit != null && after > outlet.creditLimit;
  const payload = JSON.stringify(lines.map((l) => ({ productId: l.productId, unitId: l.unitId, qty: l.qty })));
  return (
    <form action={formAction} noValidate className="space-y-4"
      onSubmit={(e) => {
        setTried(true);
        const bad = rows.find((r) => !(Number(r.qty) > 0));
        const msg = !outletId ? t('err.orders.chooseOutlet') : !lines.length ? t('err.orders.addOne') : bad ? t('orders.form.qtyMore', { name: bad.p.name }) : null;
        if (msg) { e.preventDefault(); toast.warning(msg); }
      }}>
      <input type="hidden" name="key" value={idemKey} />
      <input type="hidden" name="lines" value={payload} />
      {state?.error && <Alert title={t('orders.form.notSent')}>{state.error}</Alert>}
      <Panel>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="outletId" req>{t('orders.form.orderFor')}</Label>
            <select id="outletId" name="outletId" value={outletId} onChange={(e) => setOutletId(e.target.value)} className={inputClass(tried && !outletId)}>
              {outlets.map((o) => <option key={o.id} value={o.id}>🛒 {o.name}</option>)}
            </select>
          </div>
          <div><Label htmlFor="neededBy">{t('orders.form.neededBy')}</Label><input id="neededBy" name="neededBy" type="date" min={today()} className={inputClass()} /></div>
        </div>
        {outlet && (outlet.dues > 0 || outlet.creditLimit != null) && (
          <p className={cx('mt-3 text-sm', outlet.overdue > 0 ? 'font-semibold text-red-700' : 'text-muted')}>
            {t('orders.form.dueNow', { amount: money(outlet.dues) })}{outlet.overdue > 0 && <> · <strong>{t('orders.form.overdueAmt', { amount: money(outlet.overdue) })}</strong></>}
            {outlet.creditLimit != null && <> · {t('orders.form.creditLimit', { amount: money(outlet.creditLimit) })}</>}
          </p>
        )}
      </Panel>

      <section aria-labelledby="items-h" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="items-h" className="font-display text-lg font-bold text-brand-800">{t('orders.form.items')} <span className="text-muted">({lines.length})</span></h2>
          {lines.length > 0 && <button type="button" onClick={() => setPicking(true)} className="inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 font-semibold text-brand-700 hover:bg-brand-50"><Icon name="plus" className="h-5 w-5" />{t('orders.form.addItem')}</button>}
        </div>
        {lines.length === 0 ? (
          <EmptyState icon="cart" title={t('orders.form.empty')} action={
            <button type="button" onClick={() => setPicking(true)} className="inline-flex min-h-12 items-center gap-2 rounded-full bg-saffron-500 px-6 font-semibold text-brand-900 shadow-card active:scale-95"><Icon name="plus" className="h-5 w-5" />{t('orders.form.addItem')}</button>
          }>{t('orders.form.emptyBody')}</EmptyState>
        ) : (
          <ul className="space-y-3">
            {rows.map((r, i) => {
              const bad = tried && !(Number(r.qty) > 0);
              return (
                <li key={r.uid} className={cx('animate-fade-up rounded-2xl border bg-white p-4 shadow-card', bad ? 'animate-shake border-red-300' : 'border-line')}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-display font-bold text-brand-800 [overflow-wrap:anywhere]"><span className="text-muted">{i + 1}.</span> {r.p.name}</p>
                      <p className="text-sm text-muted">{money(r.rate)} / {r.u.code} {inclusive ? t('orders.incl') : '+'} {r.p.gstRate}% GST{!r.p.priced && ` · ${t('orders.form.priceFromCost')}`}</p>
                    </div>
                    <button type="button" onClick={() => setLines((ls) => ls.filter((x) => x.uid !== r.uid))} aria-label={t('orders.form.remove', { name: r.p.name })}
                      className="-mr-1 -mt-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-stone-500 hover:bg-red-50 hover:text-red-600"><Icon name="trash" className="h-5 w-5" /></button>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <div>
                      <label htmlFor={`q-${r.uid}`} className="mb-1 block text-sm font-semibold">{t('orders.form.quantity')}</label>
                      <input id={`q-${r.uid}`} type="number" inputMode="decimal" min={0} step="any" value={r.qty} placeholder="0" aria-invalid={bad}
                        onChange={(e) => setLines((ls) => ls.map((x) => (x.uid === r.uid ? { ...x, qty: e.target.value } : x)))} className={cx(inputClass(bad), 'text-lg font-semibold')} />
                    </div>
                    <div>
                      <label htmlFor={`u-${r.uid}`} className="mb-1 block text-sm font-semibold">{t('orders.form.unit')}</label>
                      <select id={`u-${r.uid}`} value={r.unitId} onChange={(e) => setLines((ls) => ls.map((x) => (x.uid === r.uid ? { ...x, unitId: e.target.value } : x)))} className={inputClass()}>
                        {r.p.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                      </select>
                    </div>
                  </div>
                  {Number(r.qty) > 0 && (
                    <p className="mt-2 flex flex-wrap justify-between gap-x-3 text-sm">
                      <span className="text-muted">{r.u.factor !== 1 ? `= ${fmtQty(Number(r.qty) * r.u.factor)} ${r.p.stockUnit}` : ''}</span>
                      <span className="font-semibold text-brand-800">{money(Number(r.qty) * r.rate)}</span>
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {lines.length > 0 && (
        <Panel>
          <dl className="space-y-1.5 text-sm">
            <div className="flex justify-between"><dt className="text-muted">{t('orders.form.taxable')}</dt><dd className="tabular-nums">{money(totals.subtotal)}</dd></div>
            <div className="flex justify-between"><dt className="text-muted">{inclusive ? t('orders.form.gstIncluded') : t('orders.form.gst')}</dt><dd className="tabular-nums">{money(totals.tax)}</dd></div>
            <div className="flex justify-between border-t border-line pt-2 font-display text-lg font-bold text-brand-800"><dt>{t('orders.form.estimatedTotal')}</dt><dd className="tabular-nums">{money(totals.total)}</dd></div>
          </dl>
          <p className="mt-2 text-sm text-muted">{t('orders.form.billedGood')}</p>
          {overLimit && <p className="mt-2 text-sm font-semibold text-red-700">{t('orders.form.overLimit', { amount: money(after) })}</p>}
        </Panel>
      )}
      <Panel>
        <Label htmlFor="notes">{t('orders.form.noteHo')}</Label>
        <textarea id="notes" name="notes" rows={2} maxLength={1000} className={cx(inputClass(), 'min-h-20')} placeholder={t('orders.form.notePh')} />
      </Panel>
      <Sticky>
        {totals.total > 0 && <p className="text-center font-semibold text-brand-800">{t('orders.form.total', { amount: money(totals.total) })}</p>}
        <SubmitButton full variant="accent" pendingLabel={t('orders.form.sending')}>{t('orders.place')}</SubmitButton>
      </Sticky>
      <ItemPicker open={picking} onClose={() => setPicking(false)} catalog={catalog}
        onPick={(p) => {
          if (lines.some((l) => l.productId === p.id)) { toast.info(t('orders.form.alreadyIn', { name: p.name })); return; }
          setLines((ls) => [...ls, { uid: uid(), productId: p.id, unitId: p.defaultUnitId, qty: '' }]);
          setPicking(false);
        }} />
    </form>
  );
}

// ---------- approve / pack / receive, line by line ----------
export type StepRow = { lineId: string; name: string; unit: string; max: number; hint: string };

export function StepForm({ action, mode, hidden, rows, idemKey, creditWarning }: {
  action: Action; mode: 'approve' | 'dispatch' | 'receive'; hidden: Record<string, string>; rows: StepRow[]; idemKey?: string; creditWarning?: string | null;
}) {
  const t = useT();
  const [state, formAction] = useActionState(action, undefined);
  useFeedback(state);
  const [q, setQ] = useState<Record<string, string>>(() => Object.fromEntries(rows.map((r) => [r.lineId, mode === 'dispatch' ? '' : String(r.max)])));
  const [dmg, setDmg] = useState<Record<string, string>>({});
  const [remark, setRemark] = useState<Record<string, string>>({});
  const [tried, setTried] = useState(false);
  const problem = (r: StepRow) => {
    const n = Number(q[r.lineId] || 0), d = Number(dmg[r.lineId] || 0);
    if (n < 0 || d < 0) return t('orders.form.negative');
    if (n > r.max + 1e-9) return t(mode === 'approve' ? 'orders.form.moreOrdered' : mode === 'dispatch' ? 'orders.form.moreApproved' : 'orders.form.moreSent', { qty: fmtQty(r.max), unit: r.unit });
    if (mode === 'receive' && d > n + 1e-9) return t('err.orders.damagedMoreShort');
    if (mode === 'receive' && (d > 0 || n < r.max) && !remark[r.lineId]?.trim()) return t('err.orders.writeShortShort');
    return null;
  };
  const payload = JSON.stringify(rows.map((r) => (mode === 'receive'
    ? { lineId: r.lineId, received: q[r.lineId] || '0', damaged: dmg[r.lineId] || '0', remark: remark[r.lineId] ?? '' }
    : { lineId: r.lineId, qty: q[r.lineId] || '0' })));
  const label = t(({ approve: 'orders.form.approve', dispatch: 'orders.form.packed', receive: 'orders.form.received' } as const)[mode]);
  return (
    <form action={formAction} noValidate className="space-y-3"
      onSubmit={(e) => {
        const decision = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
        if (decision === 'rejected') return;
        setTried(true);
        const bad = rows.find((r) => problem(r));
        const msg = bad ? t('orders.form.problem', { name: bad.name, problem: problem(bad) }) : mode === 'dispatch' && !rows.some((r) => Number(q[r.lineId]) > 0) ? t('err.orders.enterPacked') : null;
        if (msg) { e.preventDefault(); toast.warning(msg); }
      }}>
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {idemKey && <input type="hidden" name="key" value={idemKey} />}
      <input type="hidden" name="lines" value={payload} />
      {state?.error && <Alert title={t('orders.form.notSaved')}>{state.error}</Alert>}
      {mode !== 'approve' && (
        <div className="flex justify-end">
          <button type="button" onClick={() => setQ(Object.fromEntries(rows.map((r) => [r.lineId, String(r.max)])))}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-white px-4 font-semibold text-brand-700 shadow-card active:scale-95">
            <Icon name="check" className="h-5 w-5" />{mode === 'dispatch' ? t('orders.form.allPacked') : t('orders.form.allArrived')}</button>
        </div>
      )}
      <ul className="space-y-2">
        {rows.map((r) => {
          const prob = tried ? problem(r) : null;
          const short = mode === 'receive' && (Number(q[r.lineId] || 0) < r.max || Number(dmg[r.lineId] || 0) > 0);
          return (
            <li key={r.lineId} className={cx('rounded-2xl border bg-white p-3 shadow-card', prob ? 'animate-shake border-red-300' : 'border-line')}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <p className="font-semibold [overflow-wrap:anywhere]">{r.name}</p><p className="text-sm text-muted">{r.hint}</p>
              </div>
              <div className={cx('mt-2 grid gap-2', mode === 'receive' ? 'grid-cols-2' : 'grid-cols-1 sm:grid-cols-2')}>
                <div>
                  <label htmlFor={`s-${r.lineId}`} className="mb-1 block text-sm font-semibold">{label} ({r.unit})</label>
                  <input id={`s-${r.lineId}`} type="number" inputMode="decimal" min={0} step="any" value={q[r.lineId] ?? ''} placeholder="0" aria-invalid={!!prob}
                    onChange={(e) => setQ({ ...q, [r.lineId]: e.target.value })} className={cx(inputClass(!!prob), 'text-lg font-semibold')} />
                </div>
                {mode === 'receive' && (
                  <div>
                    <label htmlFor={`d-${r.lineId}`} className="mb-1 block text-sm font-semibold">{t('orders.form.damaged')}</label>
                    <input id={`d-${r.lineId}`} type="number" inputMode="decimal" min={0} step="any" value={dmg[r.lineId] ?? ''} placeholder="0"
                      onChange={(e) => setDmg({ ...dmg, [r.lineId]: e.target.value })} className={inputClass()} />
                  </div>
                )}
                {short && (
                  <div className="col-span-2">
                    <label htmlFor={`r-${r.lineId}`} className="mb-1 block text-sm font-semibold">{t('orders.form.whatHappened')} <span className="text-red-600">*</span></label>
                    <input id={`r-${r.lineId}`} maxLength={200} value={remark[r.lineId] ?? ''} placeholder={t('orders.form.whatPh')}
                      onChange={(e) => setRemark({ ...remark, [r.lineId]: e.target.value })} className={inputClass(tried && !remark[r.lineId]?.trim())} />
                  </div>
                )}
              </div>
              {prob && <p role="alert" className="mt-2 flex items-start gap-1.5 text-sm font-medium text-red-700"><Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />{prob}</p>}
            </li>
          );
        })}
      </ul>
      {mode === 'dispatch' && <input name="vehicleNo" maxLength={20} aria-label={t('orders.form.vehicleNo')} placeholder={t('orders.form.vehiclePh')} className={cx(inputClass(), 'uppercase')} />}
      {mode === 'approve' && creditWarning && (
        <div className="space-y-2 rounded-2xl border border-red-200 bg-red-50 p-3">
          <p className="font-semibold text-red-800">{creditWarning}</p>
          <label className="flex items-center gap-2 font-semibold"><input type="checkbox" name="override" className="h-5 w-5 accent-brand-700" />{t('orders.form.approveAnyway')}</label>
        </div>
      )}
      {mode !== 'dispatch' && (
        <textarea name="note" rows={2} maxLength={500} aria-label={t('orders.form.note')} className={cx(inputClass(), 'min-h-16')}
          placeholder={mode === 'approve' ? t('orders.form.notePhApprove') : t('orders.form.notePhOptional')} />
      )}
      <div className="flex flex-wrap gap-2">
        {mode === 'approve' && <>
          <SubmitButton name="decision" value="approved">{t('orders.form.approve')}</SubmitButton>
          <SubmitButton name="decision" value="rejected" variant="danger" confirm={t('orders.form.rejectConfirm')} confirmLabel={t('orders.form.reject')}>{t('orders.form.reject')}</SubmitButton>
        </>}
        {mode === 'dispatch' && <SubmitButton full variant="accent" pendingLabel={t('orders.form.sending')}>{t('orders.form.sendToOutlet')}</SubmitButton>}
        {mode === 'receive' && <SubmitButton full variant="accent">{t('orders.form.confirmReceived')}</SubmitButton>}
      </div>
    </form>
  );
}

// ---------- report / record a payment ----------
export function DuesPaymentForm({ action, idemKey, outlets, outletId, methods, office }: {
  action: Action; idemKey: string; outlets: OutletOption[]; outletId?: string; methods: Record<string, string>; office: boolean;
}) {
  const t = useT();
  const [state, formAction] = useActionState(action, undefined);
  useFeedback(state);
  const [oid, setOid] = useState(outletId || outlets[0]?.id || '');
  const [method, setMethod] = useState(state?.values?.method ?? 'upi');
  const outlet = outlets.find((o) => o.id === oid);
  return (
    <form action={formAction} noValidate className="space-y-4" encType="multipart/form-data"
      onSubmit={(e) => {
        const fd = new FormData(e.currentTarget);
        const msg = !oid ? t('err.orders.chooseOutlet') : !(Number(fd.get('amount')) > 0) ? t('orders.form.enterAmount')
          : method !== 'cash' && !String(fd.get('reference') ?? '').trim() ? t('orders.form.enterRef') : null;
        if (msg) { e.preventDefault(); toast.warning(msg); }
      }}>
      <input type="hidden" name="key" value={idemKey} />
      {state?.error && <Alert title={t('orders.form.notSaved')}>{state.error}</Alert>}
      <Panel>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Label htmlFor="outletId" req>{t('orders.form.outlet')}</Label>
            <select id="outletId" name="outletId" value={oid} onChange={(e) => setOid(e.target.value)} className={inputClass()}>
              {outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
            {outlet && <p className="mt-1 text-sm text-muted">{t('orders.form.dueNowShort')} <strong className="text-brand-800">{money(outlet.dues)}</strong>{outlet.overdue > 0 && <span className="font-semibold text-red-700"> · {t('orders.form.overdueAmt', { amount: money(outlet.overdue) })}</span>}</p>}
          </div>
          <div><Label htmlFor="amount" req>{t('orders.form.amountPaid')}</Label>
            <input id="amount" name="amount" type="number" inputMode="decimal" min={0} step="0.01" defaultValue={state?.values?.amount ?? (outlet?.dues ? String(outlet.dues) : '')} key={oid} className={cx(inputClass(), 'text-lg font-semibold')} /></div>
          <div><Label htmlFor="paidOn" req>{t('orders.form.paidOn')}</Label><input id="paidOn" name="paidOn" type="date" max={today()} defaultValue={state?.values?.paidOn ?? today()} className={inputClass()} /></div>
          <div><Label htmlFor="method" req>{t('orders.form.paidBy')}</Label>
            <select id="method" name="method" value={method} onChange={(e) => setMethod(e.target.value)} className={inputClass()}>
              {Object.entries(methods).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select></div>
          <div><Label htmlFor="reference" req={method !== 'cash'}>{t(method === 'cheque' ? 'orders.form.chequeNo' : method === 'upi' ? 'orders.form.upiRef' : method === 'cash' ? 'orders.form.receiptNo' : 'orders.form.utr')}</Label>
            <input id="reference" name="reference" maxLength={60} defaultValue={state?.values?.reference} className={cx(inputClass(), 'uppercase')} /></div>
        </div>
      </Panel>
      <Panel>
        <Label htmlFor="proof">{t('orders.form.proof')}</Label>
        <input id="proof" name="proof" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" capture="environment"
          className="block w-full rounded-xl border border-dashed border-stone-300 bg-white p-3 text-sm file:mr-3 file:rounded-full file:border-0 file:bg-brand-50 file:px-4 file:py-2 file:font-semibold file:text-brand-700"
          onChange={(e) => { const f = e.target.files?.[0]; if (f && f.size > 4 * 1024 * 1024) { toast.warning(t('orders.form.fileBig')); e.target.value = ''; } }} />
        <div className="mt-4"><Label htmlFor="notes">{t('orders.form.note')}</Label><textarea id="notes" name="notes" rows={2} maxLength={1000} className={cx(inputClass(), 'min-h-16')} placeholder={t('orders.form.optional')} /></div>
      </Panel>
      {!office && <p className="flex items-start gap-1.5 text-sm text-muted"><Icon name="info" className="mt-0.5 h-4 w-4 shrink-0" />{t('orders.form.hoChecks')}</p>}
      <Sticky><SubmitButton full variant="accent">{office ? t('orders.form.savePayment') : t('orders.form.sendDetails')}</SubmitButton></Sticky>
    </form>
  );
}
