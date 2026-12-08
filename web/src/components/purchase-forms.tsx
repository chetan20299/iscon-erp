'use client';
// Purchase forms, phone first: item cards, live GST totals, a receive screen with quality check,
// and a payment screen that settles bills oldest first. The server recomputes and re-checks everything.
import { useActionState, useEffect, useMemo, useRef, useState } from 'react';
import type { FormState } from '@/lib/forms';
import type { CatalogItem } from '@/lib/inventory';
import { dateLocale } from '@/lib/i18n';
import { useT } from '@/lib/i18n/client';
import { computeTotals, rejectReasonT } from '@/lib/purchasing';
import { fmtQty } from '@/lib/units';
import { SubmitButton, toast } from './client';
import { Icon } from './icon';
import { ItemPicker } from './stock-forms';
import { Alert, Badge, EmptyState, cx, inputClass } from './ui';

type Action = (s: FormState, fd: FormData) => Promise<FormState>;
const money = (n: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
let seq = 0;
const uid = () => `p${++seq}`;
const today = () => new Date().toISOString().slice(0, 10);

function useFeedback(state: FormState) {
  useEffect(() => { if (state?.error) toast.error(state.error); else if (state?.ok) toast.success(state.ok); }, [state]);
}
const Label = ({ htmlFor, children, req }: { htmlFor: string; children: React.ReactNode; req?: boolean }) =>
  <label htmlFor={htmlFor} className="mb-1.5 block font-semibold">{children}{req && <span className="text-red-600"> *</span>}</label>;
const Panel = ({ children, className }: { children: React.ReactNode; className?: string }) =>
  <section className={cx('rounded-2xl border border-line bg-white p-4 shadow-card sm:p-5', className)}>{children}</section>;
const StickySubmit = ({ children }: { children: React.ReactNode }) =>
  <div className="form-actions space-y-2">{children}</div>;

export type Party = { id: string; name: string; gstin?: string | null; state?: string | null; terms?: number };
export type VendorPrice = { vendorId: string; productId: string; unitId: string; price: number; preferred: boolean };

// ---------- request / order / bill lines ----------
type DocLine = { uid: string; productId?: string; orderLineId?: string; description: string; unitId?: string; qty: string; rate: string; gstRate: string; vendorId?: string; hint?: string };
export type InitialLine = Omit<DocLine, 'uid'>;

/**
 * mode "request": items + quantities (+ suggested vendor). "order": one vendor, rates and GST, totals.
 * "bill": vendor bill number/dates, lines usually prefilled from what was received.
 */
export function PurchaseDocForm({ action, mode, idemKey, catalog, vendors, warehouses, prices = [], initial = [], defaults = {}, taxTypeOf, submitLabel, inclusive = false }: {
  action: Action; mode: 'request' | 'order' | 'bill'; idemKey: string; catalog: CatalogItem[]; vendors: Party[]; warehouses: Party[];
  prices?: VendorPrice[]; initial?: InitialLine[]; defaults?: Record<string, string>;
  /** Rates include GST (the business's GST mode, or the order's for a bill against an order). */
  inclusive?: boolean;
  /** vendorId + warehouseId → tax type (computed on the server from GSTIN / state). */
  taxTypeOf?: Record<string, 'intra' | 'inter'>; submitLabel: string;
}) {
  const t = useT();
  const [state, formAction] = useActionState(action, undefined);
  useFeedback(state);
  const [vendorId, setVendorId] = useState(defaults.vendorId ?? '');
  const [warehouseId, setWarehouseId] = useState(defaults.warehouseId || warehouses[0]?.id || '');
  const [lines, setLines] = useState<DocLine[]>(() => initial.map((l) => ({ ...l, uid: uid() })));
  const [picking, setPicking] = useState(false);
  const [tried, setTried] = useState(false);
  const [invoiceDate, setInvoiceDate] = useState(defaults.invoiceDate ?? today());
  const [other, setOther] = useState(defaults.otherCharges ?? '');
  const [roundOff, setRoundOff] = useState(defaults.roundOff ?? '');
  const [billTax, setBillTax] = useState<'intra' | 'inter'>((defaults.taxType as 'intra' | 'inter') ?? 'intra');
  const formRef = useRef<HTMLFormElement>(null);
  const byId = useMemo(() => new Map(catalog.map((c) => [c.id, c])), [catalog]);
  const priced = mode !== 'request';
  const vendor = vendors.find((v) => v.id === vendorId);
  const taxType = mode === 'bill' ? (defaults.orderId ? (defaults.taxType as 'intra' | 'inter') : billTax) : taxTypeOf?.[`${vendorId}:${warehouseId}`] ?? 'intra';

  const priceFor = (productId: string, unitId: string, v = vendorId) => prices.find((p) => p.vendorId === v && p.productId === productId && p.unitId === unitId)?.price;
  const add = (p: CatalogItem) => {
    if (lines.some((l) => l.productId === p.id)) { toast.info(t('purchasing.f.alreadyInList', { name: p.name })); return; }
    const unit = p.units.find((u) => u.id === p.defaultUnitId) ?? p.units[0];
    const vp = prices.filter((x) => x.productId === p.id).sort((a, b) => Number(b.preferred) - Number(a.preferred) || a.price - b.price)[0];
    const rate = priceFor(p.id, unit.id) ?? p.defaultCost * unit.factor;
    setLines((ls) => [...ls, { uid: uid(), productId: p.id, description: p.name, unitId: unit.id, qty: '', rate: String(Number(rate.toFixed(2))),
      gstRate: String(p.gstRate), vendorId: mode === 'request' ? vp?.vendorId : undefined }]);
    setPicking(false);
  };
  const set = (u: string, patch: Partial<DocLine>) => setLines((ls) => ls.map((l) => (l.uid === u ? { ...l, ...patch } : l)));
  const problem = (l: DocLine) => {
    if (!(Number(l.qty) > 0)) return t('purchasing.f.qtyMore0');
    if (priced && (l.rate === '' || Number(l.rate) < 0)) return t('purchasing.f.enterRate');
    if (mode === 'bill' && !l.description.trim()) return t('purchasing.f.describe');
    return null;
  };
  const totals = computeTotals(lines.map((l) => ({ qty: Number(l.qty) || 0, rate: Number(l.rate) || 0, gstRate: Number(l.gstRate) || 0 })), taxType,
    Number(other) || 0, Number(roundOff) || 0, inclusive);
  const dueDefault = vendor?.terms !== undefined ? new Date(new Date(invoiceDate).getTime() + (vendor.terms ?? 0) * 86_400_000).toISOString().slice(0, 10) : '';
  const payload = JSON.stringify(lines.map((l) => ({ productId: l.productId ?? '', orderLineId: l.orderLineId ?? '', unitId: l.unitId ?? '', description: l.description,
    qty: l.qty, rate: l.rate, gstRate: l.gstRate, vendorId: l.vendorId ?? '' })));

  return (
    <form ref={formRef} action={formAction} noValidate className="space-y-4" encType="multipart/form-data"
      onSubmit={(e) => {
        setTried(true);
        const bad = lines.find((l) => problem(l));
        const msg = mode !== 'bill' && !warehouseId ? t('purchasing.f.chooseWarehouse') : mode !== 'request' && !vendorId ? t('purchasing.f.chooseVendor')
          : mode === 'bill' && !String(new FormData(e.currentTarget).get('vendorInvoiceNo') ?? '').trim() ? t('purchasing.f.enterBillNo')
          : !lines.length ? t('purchasing.f.addOne') : bad ? `${bad.description}: ${problem(bad)}` : null;
        if (msg) { e.preventDefault(); toast.warning(msg); formRef.current?.querySelector('[data-bad="true"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      }}>
      <input type="hidden" name="key" value={idemKey} />
      <input type="hidden" name="lines" value={payload} />
      {defaults.requestId && <input type="hidden" name="requestId" value={defaults.requestId} />}
      {defaults.orderId && <input type="hidden" name="orderId" value={defaults.orderId} />}
      {mode === 'bill' && !defaults.orderId && <input type="hidden" name="taxType" value={billTax} />}
      {state?.error && <Alert title={t('purchasing.f.notSaved')}>{state.error}</Alert>}

      <Panel>
        <div className="grid gap-4 sm:grid-cols-2">
          {mode !== 'request' && (
            <div>
              <Label htmlFor="vendorId" req>{t('purchasing.f.vendor')}</Label>
              <select id="vendorId" name="vendorId" value={vendorId} disabled={!!defaults.lockVendor}
                onChange={(e) => { const v = e.target.value; setVendorId(v); if (mode === 'order') setLines((ls) => ls.map((l) => { const pr = l.productId && l.unitId ? priceFor(l.productId, l.unitId, v) : undefined; return pr !== undefined ? { ...l, rate: String(pr) } : l; })); }}
                className={inputClass(tried && !vendorId)}>
                <option value="">{t('purchasing.f.choose')}</option>
                {vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
              {defaults.lockVendor && <input type="hidden" name="vendorId" value={vendorId} />}
            </div>
          )}
          {mode !== 'bill' && (
            <div>
              <Label htmlFor="warehouseId" req>{mode === 'request' ? t('purchasing.f.neededAt') : t('purchasing.f.deliverTo')}</Label>
              <select id="warehouseId" name="warehouseId" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} className={inputClass(tried && !warehouseId)}>
                {warehouses.map((w) => <option key={w.id} value={w.id}>🏭 {w.name}</option>)}
              </select>
            </div>
          )}
          {mode === 'request' && <div><Label htmlFor="neededBy">{t('purchasing.f.neededBy')}</Label><input id="neededBy" name="neededBy" type="date" min={today()} className={inputClass()} /></div>}
          {mode === 'order' && <div><Label htmlFor="expectedDate">{t('purchasing.f.expectedDelivery')}</Label><input id="expectedDate" name="expectedDate" type="date" min={today()} defaultValue={defaults.expectedDate} className={inputClass()} /></div>}
          {mode === 'bill' && (
            <>
              <div><Label htmlFor="vendorInvoiceNo" req>{t('purchasing.f.vendorBillNo')}</Label><input id="vendorInvoiceNo" name="vendorInvoiceNo" maxLength={40} defaultValue={defaults.vendorInvoiceNo} className={cx(inputClass(), 'uppercase')} placeholder={t('purchasing.f.asPrinted')} /></div>
              <div><Label htmlFor="invoiceDate" req>{t('purchasing.f.billDate')}</Label><input id="invoiceDate" name="invoiceDate" type="date" max={today()} value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} className={inputClass()} /></div>
              <div><Label htmlFor="dueDate">{t('purchasing.f.dueDate')}</Label><input id="dueDate" name="dueDate" type="date" min={invoiceDate} key={dueDefault} defaultValue={dueDefault} className={inputClass()} />
                <p className="mt-1 text-sm text-muted">{vendor ? t('purchasing.f.creditFor', { days: vendor.terms ?? 0, name: vendor.name }) : t('purchasing.f.fromCreditDays')}</p></div>
              {!defaults.orderId && (
                <div><Label htmlFor="taxSel">{t('purchasing.f.gstType')}</Label>
                  <select id="taxSel" value={billTax} onChange={(e) => setBillTax(e.target.value as 'intra' | 'inter')} className={inputClass()}>
                    <option value="intra">{t('purchasing.f.intra')}</option><option value="inter">{t('purchasing.f.inter')}</option>
                  </select></div>
              )}
            </>
          )}
        </div>
      </Panel>

      <section aria-labelledby="items-h" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="items-h" className="font-display text-lg font-bold text-brand-800">{t('purchasing.f.items')} <span className="text-muted">({lines.length})</span></h2>
          {lines.length > 0 && <button type="button" onClick={() => setPicking(true)} className="inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 font-semibold text-brand-700 hover:bg-brand-50"><Icon name="plus" className="h-5 w-5" />{t('purchasing.f.addItem')}</button>}
        </div>
        {lines.length === 0 ? (
          <EmptyState icon="box" title={t('purchasing.f.noItems')} action={
            <button type="button" onClick={() => setPicking(true)} className="inline-flex min-h-12 items-center gap-2 rounded-full bg-saffron-500 px-6 font-semibold text-brand-900 shadow-card active:scale-95"><Icon name="plus" className="h-5 w-5" />{t('purchasing.f.addItem')}</button>
          }>{t('purchasing.f.tapAdd')}</EmptyState>
        ) : (
          <ul className="space-y-3">
            {lines.map((l, i) => {
              const p = l.productId ? byId.get(l.productId) : undefined;
              const unit = p?.units.find((u) => u.id === l.unitId);
              const prob = tried ? problem(l) : null;
              const amount = (Number(l.qty) || 0) * (Number(l.rate) || 0);
              const offers = mode === 'request' && p ? prices.filter((x) => x.productId === p.id).sort((a, b) => a.price - b.price) : [];
              return (
                <li key={l.uid} data-bad={!!prob} className={cx('animate-fade-up rounded-2xl border bg-white p-4 shadow-card', prob ? 'animate-shake border-red-300' : 'border-line')}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      {mode === 'bill' && !p ? (
                        <input aria-label={t('purchasing.f.description')} value={l.description} maxLength={200} onChange={(e) => set(l.uid, { description: e.target.value })} className={inputClass(!!prob && !l.description.trim())} placeholder={t('purchasing.f.itemOrService')} />
                      ) : (
                        <p className="font-display font-bold text-brand-800 [overflow-wrap:anywhere]"><span className="text-muted">{i + 1}.</span> {l.description}</p>
                      )}
                      {p && <p className="text-sm text-muted">{p.sku}{l.hint && <> · {l.hint}</>}</p>}
                    </div>
                    <button type="button" onClick={() => setLines((ls) => ls.filter((x) => x.uid !== l.uid))} aria-label={t('purchasing.f.remove', { name: l.description })}
                      className="-mr-1 -mt-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-stone-500 hover:bg-red-50 hover:text-red-600"><Icon name="trash" className="h-5 w-5" /></button>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div>
                      <label htmlFor={`q-${l.uid}`} className="mb-1 block text-sm font-semibold">{t('purchasing.f.quantity')}</label>
                      <input id={`q-${l.uid}`} type="number" inputMode="decimal" min={0} step="any" value={l.qty} placeholder="0" aria-invalid={!!prob}
                        onChange={(e) => set(l.uid, { qty: e.target.value })} className={cx(inputClass(!!prob && !(Number(l.qty) > 0)), 'text-lg font-semibold')} />
                    </div>
                    {p ? (
                      <div>
                        <label htmlFor={`u-${l.uid}`} className="mb-1 block text-sm font-semibold">{t('purchasing.f.unit')}</label>
                        <select id={`u-${l.uid}`} value={l.unitId} disabled={!!l.orderLineId} className={inputClass()}
                          onChange={(e) => {
                            const nu = p.units.find((u) => u.id === e.target.value)!;
                            const pr = priceFor(p.id, nu.id);
                            set(l.uid, { unitId: nu.id, rate: pr !== undefined ? String(pr) : String(Number(((Number(l.rate) || 0) / (unit?.factor ?? 1) * nu.factor).toFixed(2))) });
                          }}>
                          {p.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                        </select>
                      </div>
                    ) : <div />}
                    {priced && (
                      <>
                        <div>
                          <label htmlFor={`r-${l.uid}`} className="mb-1 block text-sm font-semibold">{t('purchasing.f.rate')}{unit ? ` / ${unit.code}` : ''}</label>
                          <input id={`r-${l.uid}`} type="number" inputMode="decimal" min={0} step="any" value={l.rate} onChange={(e) => set(l.uid, { rate: e.target.value })} className={inputClass(!!prob && l.rate === '')} />
                        </div>
                        <div>
                          <label htmlFor={`g-${l.uid}`} className="mb-1 block text-sm font-semibold">GST %</label>
                          <select id={`g-${l.uid}`} value={l.gstRate} onChange={(e) => set(l.uid, { gstRate: e.target.value })} className={inputClass()}>
                            {['0', '5', '12', '18', '28', '3', '0.25', '40'].map((g) => <option key={g} value={g}>{g}%</option>)}
                          </select>
                        </div>
                      </>
                    )}
                  </div>
                  {offers.length > 0 && (
                    <div className="mt-3">
                      <label htmlFor={`v-${l.uid}`} className="mb-1 block text-sm font-semibold">{t('purchasing.f.suggestedVendor')} <span className="font-normal text-muted">{t('purchasing.f.cheapestFirst')}</span></label>
                      <select id={`v-${l.uid}`} value={l.vendorId ?? ''} onChange={(e) => set(l.uid, { vendorId: e.target.value || undefined })} className={inputClass()}>
                        <option value="">{t('purchasing.f.noPreference')}</option>
                        {offers.map((o, k) => <option key={o.vendorId + o.unitId} value={o.vendorId}>{vendors.find((v) => v.id === o.vendorId)?.name} · {money(o.price)}/{p?.units.find((u) => u.id === o.unitId)?.code}{k === 0 ? ` · ${t('purchasing.f.lowest')}` : ''}{o.preferred ? ` · ${t('purchasing.f.preferred')}` : ''}</option>)}
                      </select>
                    </div>
                  )}
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
                    {unit && unit.factor !== 1 && Number(l.qty) > 0 ? <span className="text-muted">= {fmtQty((Number(l.qty) || 0) * unit.factor)} {p?.stockUnit}</span> : <span />}
                    {priced && amount > 0 && <span className="font-semibold text-brand-800">{money(amount)} {inclusive ? t('purchasing.f.incl') : '+'} {l.gstRate}% GST</span>}
                  </div>
                  {prob && <p role="alert" className="mt-2 flex items-start gap-1.5 text-sm font-medium text-red-700"><Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />{prob}</p>}
                </li>
              );
            })}
          </ul>
        )}
        {mode === 'bill' && (
          <button type="button" onClick={() => setLines((ls) => [...ls, { uid: uid(), description: '', qty: '1', rate: '', gstRate: '18' }])}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-dashed border-brand-300 px-4 font-semibold text-brand-700 hover:bg-brand-50">
            <Icon name="plus" className="h-5 w-5" />{t('purchasing.f.addService')}</button>
        )}
      </section>

      {priced && lines.length > 0 && (
        <Panel>
          {mode === 'bill' && (
            <div className="mb-4 grid grid-cols-2 gap-3">
              <div><Label htmlFor="otherCharges">{t('purchasing.f.freightRs')}</Label><input id="otherCharges" name="otherCharges" type="number" inputMode="decimal" min={0} step="any" value={other} onChange={(e) => setOther(e.target.value)} className={inputClass()} placeholder="0" /></div>
              <div><Label htmlFor="roundOff">{t('purchasing.f.roundOffRs')}</Label><input id="roundOff" name="roundOff" type="number" inputMode="decimal" min={-1} max={1} step="0.01" value={roundOff} onChange={(e) => setRoundOff(e.target.value)} className={inputClass()} placeholder="0.00" /></div>
            </div>
          )}
          <dl className="space-y-1.5 text-sm">
            <div className="flex justify-between"><dt className="text-muted">{t('purchasing.f.taxable')}{inclusive ? ` ${t('purchasing.f.ratesInclude')}` : ''}</dt><dd className="tabular-nums">{money(totals.subtotal)}</dd></div>
            {taxType === 'intra'
              ? <><div className="flex justify-between"><dt className="text-muted">CGST</dt><dd className="tabular-nums">{money(totals.cgst)}</dd></div>
                  <div className="flex justify-between"><dt className="text-muted">SGST</dt><dd className="tabular-nums">{money(totals.sgst)}</dd></div></>
              : <div className="flex justify-between"><dt className="text-muted">IGST</dt><dd className="tabular-nums">{money(totals.igst)}</dd></div>}
            {mode === 'bill' && Number(other) > 0 && <div className="flex justify-between"><dt className="text-muted">{t('purchasing.f.freight')}</dt><dd className="tabular-nums">{money(Number(other))}</dd></div>}
            {mode === 'bill' && Number(roundOff) !== 0 && <div className="flex justify-between"><dt className="text-muted">{t('purchasing.f.roundOff')}</dt><dd className="tabular-nums">{money(Number(roundOff))}</dd></div>}
            <div className="flex justify-between border-t border-line pt-2 font-display text-lg font-bold text-brand-800"><dt>{t('common.total')}</dt><dd className="tabular-nums">{money(totals.total)}</dd></div>
          </dl>
          {defaults.approvalNote && <p className="mt-3 flex items-start gap-1.5 text-sm text-muted"><Icon name="info" className="mt-0.5 h-4 w-4 shrink-0" />{defaults.approvalNote}</p>}
        </Panel>
      )}

      <Panel>
        <Label htmlFor="notes">{t('purchasing.f.note')}</Label>
        <textarea id="notes" name="notes" rows={2} maxLength={1000} className={cx(inputClass(), 'min-h-20')} placeholder={t('purchasing.f.optional')} />
        {mode === 'bill' && (
          <div className="mt-4">
            <Label htmlFor="file">{t('purchasing.f.billPhoto')}</Label>
            <input id="file" name="file" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" capture="environment"
              className="block w-full rounded-xl border border-dashed border-stone-300 bg-white p-3 text-sm file:mr-3 file:rounded-full file:border-0 file:bg-brand-50 file:px-4 file:py-2 file:font-semibold file:text-brand-700"
              onChange={(e) => { const f = e.target.files?.[0]; if (f && f.size > 4 * 1024 * 1024) { toast.warning(t('purchasing.f.fileBig')); e.target.value = ''; } }} />
            <p className="mt-1 text-sm text-muted">{t('purchasing.f.upTo4')}</p>
          </div>
        )}
      </Panel>

      <StickySubmit>
        {priced && totals.total > 0 && <p className="text-center font-semibold text-brand-800">{t('common.total')} {money(totals.total)}</p>}
        <SubmitButton full variant="accent">{submitLabel}</SubmitButton>
      </StickySubmit>
      <ItemPicker open={picking} onClose={() => setPicking(false)} catalog={catalog} onPick={add} />
    </form>
  );
}

// ---------- receive goods with quality check ----------
export type ReceiveRow = { orderLineId: string; name: string; sku: string; unit: string; ordered: number; open: number; trackBatches: boolean; trackExpiry: boolean };

export function ReceiveForm({ action, idemKey, orderId, rows, rejectReasons }: { action: Action; idemKey: string; orderId: string; rows: ReceiveRow[]; rejectReasons: string[] }) {
  const t = useT();
  const [state, formAction] = useActionState(action, undefined);
  useFeedback(state);
  const [v, setV] = useState<Record<string, { received: string; rejected: string; reason: string; batch: string; expiry: string }>>(
    () => Object.fromEntries(rows.map((r) => [r.orderLineId, { received: '', rejected: '', reason: '', batch: '', expiry: '' }])));
  const [tried, setTried] = useState(false);
  const set = (id: string, patch: Partial<(typeof v)[string]>) => setV((s) => ({ ...s, [id]: { ...s[id], ...patch } }));
  const problem = (r: ReceiveRow) => {
    const x = v[r.orderLineId]; const rec = Number(x.received) || 0; const rej = Number(x.rejected) || 0;
    if (!rec) return null;
    if (rej > rec) return t('purchasing.f.rejMoreThanRec');
    if (rej > 0 && !x.reason) return t('purchasing.f.chooseWhy');
    if (rec - rej > r.open + 1e-9) return t('purchasing.f.onlyOpen', { qty: fmtQty(r.open), unit: r.unit });
    if (rec - rej > 0 && r.trackExpiry && !x.expiry) return t('purchasing.f.enterExpiry');
    return null;
  };
  const filled = rows.filter((r) => Number(v[r.orderLineId].received) > 0);
  const payload = JSON.stringify(filled.map((r) => { const x = v[r.orderLineId]; return { orderLineId: r.orderLineId, received: x.received, rejected: x.rejected || '0', rejectReason: x.reason, batchNo: x.batch, expiryDate: x.expiry }; }));
  return (
    <form action={formAction} noValidate className="space-y-4"
      onSubmit={(e) => {
        setTried(true);
        const bad = rows.find((r) => problem(r));
        const msg = !filled.length ? t('purchasing.f.enterReceived') : bad ? `${bad.name}: ${problem(bad)}` : null;
        if (msg) { e.preventDefault(); toast.warning(msg); }
      }}>
      <input type="hidden" name="key" value={idemKey} />
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="lines" value={payload} />
      {state?.error && <Alert title={t('purchasing.f.notSaved')}>{state.error}</Alert>}
      <Panel>
        <div className="grid gap-4 sm:grid-cols-3">
          <div><Label htmlFor="receivedOn" req>{t('purchasing.f.receivedOn')}</Label><input id="receivedOn" name="receivedOn" type="date" max={today()} defaultValue={today()} className={inputClass()} /></div>
          <div><Label htmlFor="challanNo">{t('purchasing.f.challan')}</Label><input id="challanNo" name="challanNo" maxLength={60} className={inputClass()} placeholder={t('purchasing.f.optional')} /></div>
          <div><Label htmlFor="vehicleNo">{t('purchasing.f.vehicle')}</Label><input id="vehicleNo" name="vehicleNo" maxLength={20} className={cx(inputClass(), 'uppercase')} placeholder="GJ01AB1234" /></div>
        </div>
      </Panel>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-lg font-bold text-brand-800">{t('purchasing.f.checkEach')}</h2>
        <button type="button" onClick={() => setV((s) => Object.fromEntries(rows.map((r) => [r.orderLineId, { ...s[r.orderLineId], received: String(r.open) }])))}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-white px-4 font-semibold text-brand-700 shadow-card active:scale-95"><Icon name="check" className="h-5 w-5" />{t('purchasing.f.allAsOrdered')}</button>
      </div>
      <ul className="space-y-3">
        {rows.map((r) => {
          const x = v[r.orderLineId]; const prob = tried ? problem(r) : null;
          const accepted = Math.max(0, (Number(x.received) || 0) - (Number(x.rejected) || 0));
          return (
            <li key={r.orderLineId} className={cx('rounded-2xl border bg-white p-4 shadow-card', prob ? 'animate-shake border-red-300' : 'border-line')}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0"><p className="font-display font-bold text-brand-800 [overflow-wrap:anywhere]">{r.name}</p>
                  <p className="text-sm text-muted">{r.sku} · {t('purchasing.f.orderedQty', { qty: `${fmtQty(r.ordered)} ${r.unit}` })} · {t('purchasing.f.openLabel')} <strong className="text-brand-700">{fmtQty(r.open)} {r.unit}</strong></p></div>
                {accepted > 0 && <Badge tone="green">{t('purchasing.f.acceptedN', { qty: fmtQty(accepted) })}</Badge>}
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <div><label htmlFor={`rc-${r.orderLineId}`} className="mb-1 block text-sm font-semibold">{t('purchasing.f.receivedUnit', { unit: r.unit })}</label>
                  <input id={`rc-${r.orderLineId}`} type="number" inputMode="decimal" min={0} step="any" value={x.received} placeholder="0" onChange={(e) => set(r.orderLineId, { received: e.target.value })} className={cx(inputClass(!!prob), 'text-lg font-semibold')} /></div>
                <div><label htmlFor={`rj-${r.orderLineId}`} className="mb-1 block text-sm font-semibold">{t('purchasing.f.rejected')}</label>
                  <input id={`rj-${r.orderLineId}`} type="number" inputMode="decimal" min={0} step="any" value={x.rejected} placeholder="0" onChange={(e) => set(r.orderLineId, { rejected: e.target.value })} className={inputClass()} /></div>
                {Number(x.rejected) > 0 && (
                  <div className="col-span-2"><label htmlFor={`rr-${r.orderLineId}`} className="mb-1 block text-sm font-semibold">{t('purchasing.f.whyRejected')} <span className="text-red-600">*</span></label>
                    <select id={`rr-${r.orderLineId}`} value={x.reason} onChange={(e) => set(r.orderLineId, { reason: e.target.value })} className={inputClass(tried && !x.reason)}>
                      <option value="">{t('purchasing.f.choose')}</option>{rejectReasons.map((o) => <option key={o} value={o}>{rejectReasonT(t, o)}</option>)}
                    </select></div>
                )}
                {(r.trackBatches || r.trackExpiry) && accepted > 0 && (
                  <>
                    <div><label htmlFor={`b-${r.orderLineId}`} className="mb-1 block text-sm font-semibold">{t('purchasing.f.batch')}</label>
                      <input id={`b-${r.orderLineId}`} value={x.batch} maxLength={40} onChange={(e) => set(r.orderLineId, { batch: e.target.value.toUpperCase() })} className={cx(inputClass(), 'uppercase')} placeholder={t('purchasing.f.autoIfEmpty')} /></div>
                    <div><label htmlFor={`e-${r.orderLineId}`} className="mb-1 block text-sm font-semibold">{t('purchasing.f.expiry')}{r.trackExpiry && <span className="text-red-600"> *</span>}</label>
                      <input id={`e-${r.orderLineId}`} type="date" min={today()} value={x.expiry} onChange={(e) => set(r.orderLineId, { expiry: e.target.value })} className={inputClass(tried && r.trackExpiry && !x.expiry)} /></div>
                  </>
                )}
              </div>
              {prob && <p role="alert" className="mt-2 flex items-start gap-1.5 text-sm font-medium text-red-700"><Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />{prob}</p>}
            </li>
          );
        })}
      </ul>
      <Panel><Label htmlFor="notes">{t('purchasing.f.note')}</Label><textarea id="notes" name="notes" rows={2} maxLength={1000} className={cx(inputClass(), 'min-h-20')} placeholder={t('purchasing.f.noteEgTorn')} /></Panel>
      <StickySubmit><SubmitButton full variant="accent">{t('purchasing.f.saveGrn', { n: filled.length })}</SubmitButton></StickySubmit>
    </form>
  );
}

// ---------- payment with bill settlement ----------
export type OpenBill = { id: string; number: string; vendorInvoiceNo: string; dueDate: string; outstanding: number; overdue: boolean };

function AllocationTable({ bills, alloc, setAlloc, budget }: { bills: OpenBill[]; alloc: Record<string, string>; setAlloc: (a: Record<string, string>) => void; budget: number }) {
  const t = useT();
  const autoFill = () => {
    let left = budget; const next: Record<string, string> = {};
    for (const b of bills) { const take = Math.max(0, Math.min(left, b.outstanding)); next[b.id] = take ? String(Math.round(take * 100) / 100) : ''; left -= take; }
    setAlloc(next);
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold">{t('purchasing.f.settleBills')} <span className="font-normal text-muted">{t('purchasing.f.oldestFirst')}</span></p>
        <button type="button" onClick={autoFill} disabled={!budget} className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-line bg-white px-4 text-sm font-semibold text-brand-700 shadow-card disabled:opacity-40"><Icon name="sparkle" className="h-4 w-4" />{t('purchasing.f.fillAuto')}</button>
      </div>
      <ul className="divide-y divide-line rounded-2xl border border-line">
        {bills.map((b) => {
          const val = Number(alloc[b.id]) || 0; const over = val > b.outstanding + 0.001;
          return (
            <li key={b.id} className="flex flex-wrap items-center gap-3 p-3">
              <div className="min-w-[10rem] flex-1">
                <p className="truncate font-semibold">{b.vendorInvoiceNo} <span className="text-sm font-normal text-muted">{b.number}</span></p>
                <p className={cx('text-sm', b.overdue ? 'font-semibold text-red-700' : 'text-muted')}>{t('purchasing.f.pendingDue', { amount: money(b.outstanding), date: new Date(b.dueDate).toLocaleDateString(dateLocale(t.locale), { day: 'numeric', month: 'short' }) })}</p>
              </div>
              <input type="number" inputMode="decimal" min={0} step="0.01" aria-label={t('purchasing.f.amountFor', { no: b.vendorInvoiceNo })} value={alloc[b.id] ?? ''} placeholder="0"
                onChange={(e) => setAlloc({ ...alloc, [b.id]: e.target.value })} className={cx(inputClass(over), 'ml-auto max-w-32 text-right tabular-nums')} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function PaymentForm({ action, idemKey, vendors, vendorId, bills, methods, preselect, advance }: {
  action: Action; idemKey: string; vendors: Party[]; vendorId?: string; bills: OpenBill[]; methods: Record<string, string>; preselect?: string;
  advance: number;
}) {
  const t = useT();
  const [state, formAction] = useActionState(action, undefined);
  useFeedback(state);
  const [amount, setAmount] = useState(state?.values?.amount ?? (preselect ? String(bills.find((b) => b.id === preselect)?.outstanding ?? '') : ''));
  const [method, setMethod] = useState(state?.values?.method ?? 'upi');
  const [alloc, setAlloc] = useState<Record<string, string>>(() => preselect ? { [preselect]: String(bills.find((b) => b.id === preselect)?.outstanding ?? '') } : {});
  const used = Object.values(alloc).reduce((s, x) => s + (Number(x) || 0), 0);
  const amt = Number(amount) || 0;
  const overBill = bills.find((b) => (Number(alloc[b.id]) || 0) > b.outstanding + 0.001);
  return (
    <form action={formAction} noValidate className="space-y-4" encType="multipart/form-data"
      onSubmit={(e) => {
        const ref = String(new FormData(e.currentTarget).get('reference') ?? '').trim();
        const msg = !vendorId ? t('purchasing.f.chooseVendor') : !(amt > 0) ? t('purchasing.f.enterPaid') : method !== 'cash' && !ref ? t('purchasing.f.enterRef')
          : overBill ? t('purchasing.f.moreThanPending', { no: overBill.vendorInvoiceNo }) : used > amt + 0.001 ? t('purchasing.f.billsMore') : null;
        if (msg) { e.preventDefault(); toast.warning(msg); }
      }}>
      <input type="hidden" name="key" value={idemKey} />
      <input type="hidden" name="vendorId" value={vendorId ?? ''} />
      <input type="hidden" name="allocations" value={JSON.stringify(Object.entries(alloc).filter(([, a]) => Number(a) > 0).map(([invoiceId, a]) => ({ invoiceId, amount: a })))} />
      {state?.error && <Alert tone={state.data?.duplicate ? 'amber' : 'red'} title={state.data?.duplicate ? t('purchasing.f.possibleDup') : t('purchasing.f.notSaved')}>{state.error}</Alert>}
      <Panel>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Label htmlFor="vendorSel" req>{t('purchasing.f.vendor')}</Label>
            <select id="vendorSel" value={vendorId ?? ''} className={inputClass()}
              onChange={(e) => { window.location.search = e.target.value ? `?vendor=${e.target.value}` : ''; }}>
              <option value="">{t('purchasing.f.choose')}</option>
              {vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
            {advance > 0 && <p className="mt-1 text-sm font-medium text-saffron-700">{t('purchasing.f.hasAdvance', { amount: money(advance) })}</p>}
          </div>
          <div><Label htmlFor="amount" req>{t('purchasing.f.amountPaid')}</Label>
            <input id="amount" name="amount" type="number" inputMode="decimal" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className={cx(inputClass(), 'text-lg font-semibold')} /></div>
          <div><Label htmlFor="paidOn" req>{t('purchasing.f.paidOn')}</Label><input id="paidOn" name="paidOn" type="date" max={today()} defaultValue={state?.values?.paidOn ?? today()} className={inputClass()} /></div>
          <div><Label htmlFor="method" req>{t('purchasing.f.paidBy')}</Label>
            <select id="method" name="method" value={method} onChange={(e) => setMethod(e.target.value)} className={inputClass()}>
              {Object.entries(methods).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select></div>
          <div><Label htmlFor="reference" req={method !== 'cash'}>{method === 'cheque' ? t('purchasing.f.chequeNo') : method === 'upi' ? t('purchasing.f.upiRef') : t('purchasing.f.utr')}</Label>
            <input id="reference" name="reference" maxLength={60} defaultValue={state?.values?.reference} className={cx(inputClass(), 'uppercase')} placeholder={method === 'cash' ? t('purchasing.f.optional') : ''} /></div>
        </div>
      </Panel>
      {vendorId && (
        <Panel>
          {bills.length ? <AllocationTable bills={bills} alloc={alloc} setAlloc={setAlloc} budget={amt} />
            : <p className="text-muted">{t('purchasing.f.noPendingBills')}</p>}
          {amt > 0 && (
            <p className={cx('mt-3 text-sm font-semibold', used > amt + 0.001 ? 'text-red-700' : 'text-brand-800')}>
              {t('purchasing.f.againstBills', { amount: money(used) })} · {used > amt ? t('purchasing.f.tooMuch', { amount: money(used - amt) }) : t('purchasing.f.keptAdvance', { amount: money(amt - used) })}</p>
          )}
        </Panel>
      )}
      <Panel>
        <Label htmlFor="notes">{t('purchasing.f.note')}</Label>
        <textarea id="notes" name="notes" rows={2} maxLength={1000} defaultValue={state?.values?.notes} className={cx(inputClass(), 'min-h-20')} placeholder={t('purchasing.f.optional')} />
        <div className="mt-4"><Label htmlFor="proof">{t('purchasing.f.proof')}</Label>
          <input id="proof" name="proof" type="file" accept="image/jpeg,image/png,image/webp,application/pdf"
            className="block w-full rounded-xl border border-dashed border-stone-300 bg-white p-3 text-sm file:mr-3 file:rounded-full file:border-0 file:bg-brand-50 file:px-4 file:py-2 file:font-semibold file:text-brand-700"
            onChange={(e) => { const f = e.target.files?.[0]; if (f && f.size > 4 * 1024 * 1024) { toast.warning(t('purchasing.f.fileOver4')); e.target.value = ''; } }} /></div>
        {state?.data?.duplicate && (
          <label className="mt-4 flex min-h-12 items-center gap-3 rounded-xl border border-saffron-300 bg-saffron-50 px-4 font-semibold text-saffron-800">
            <input type="checkbox" name="confirmDuplicate" value="1" className="h-5 w-5 accent-saffron-600" />{t('purchasing.f.differentPayment')}</label>
        )}
      </Panel>
      <StickySubmit><SubmitButton full variant="accent">{amt > 0 ? t('purchasing.f.savePaymentOf', { amount: money(amt) }) : t('purchasing.f.savePayment')}</SubmitButton></StickySubmit>
    </form>
  );
}

/** Use an advance / unused note against bills. */
export function AllocateForm({ action, bills, available, hidden }: { action: Action; bills: OpenBill[]; available: number; hidden: Record<string, string> }) {
  const t = useT();
  const [state, formAction] = useActionState(action, undefined);
  useFeedback(state);
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const used = Object.values(alloc).reduce((s, x) => s + (Number(x) || 0), 0);
  return (
    <form action={formAction} className="space-y-3" onSubmit={(e) => { if (!(used > 0)) { e.preventDefault(); toast.warning(t('purchasing.f.enterAgainst')); } else if (used > available + 0.001) { e.preventDefault(); toast.warning(t('purchasing.f.onlyFree', { amount: money(available) })); } }}>
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <input type="hidden" name="allocations" value={JSON.stringify(Object.entries(alloc).filter(([, a]) => Number(a) > 0).map(([invoiceId, a]) => ({ invoiceId, amount: a })))} />
      {state?.error && <Alert title={t('purchasing.f.notSaved')}>{state.error}</Alert>}
      <AllocationTable bills={bills} alloc={alloc} setAlloc={setAlloc} budget={available} />
      <p className="text-sm font-semibold text-brand-800">{t('purchasing.f.using', { used: money(used), available: money(available) })}</p>
      <SubmitButton variant="primary">{t('purchasing.f.settleBills')}</SubmitButton>
    </form>
  );
}

// ---------- approve / reject / status with a note ----------
export type Decision = { value: string; label: string; variant?: 'primary' | 'danger' | 'secondary' | 'accent'; confirm?: string; noteRequired?: boolean };

export function DecisionForm({ action, hidden, field = 'decision', decisions, notePlaceholder, extra }: {
  action: Action; hidden: Record<string, string>; field?: string; decisions: Decision[]; notePlaceholder?: string; extra?: React.ReactNode;
}) {
  const t = useT();
  const [state, formAction] = useActionState(action, undefined);
  useFeedback(state);
  return (
    <form action={formAction} className="space-y-3">
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {state?.error && <Alert title={t('purchasing.f.notSaved')}>{state.error}</Alert>}
      {extra}
      <textarea name="note" rows={2} maxLength={500} aria-label={t('purchasing.f.note')} placeholder={notePlaceholder ?? t('purchasing.f.noteReject')} className={cx(inputClass(), 'min-h-16')} />
      <div className="flex flex-wrap gap-2">
        {decisions.map((d) => (
          <SubmitButton key={d.value} name={field} value={d.value} variant={d.variant ?? 'primary'} confirm={d.confirm} confirmLabel={d.label}>{d.label}</SubmitButton>
        ))}
      </div>
    </form>
  );
}

// ---------- debit / credit note, optional purchase return ----------
export type ReturnRow = { productId: string; unitId: string; name: string; unit: string; accepted: number; rate: number; gstRate: number; inclusive?: boolean };

export function NoteForm({ action, idemKey, vendors, vendorId, bills, billId, receiptId, returnRows = [] }: {
  action: Action; idemKey: string; vendors: Party[]; vendorId?: string; bills: OpenBill[]; billId?: string; receiptId?: string; returnRows?: ReturnRow[];
}) {
  const [state, formAction] = useActionState(action, undefined);
  useFeedback(state);
  const t = useT();
  const [kind, setKind] = useState<'debit' | 'credit'>('debit');
  const [qty, setQty] = useState<Record<string, string>>({});
  const returnValue = returnRows.reduce((s, r) => s + (Number(qty[r.productId]) || 0) * r.rate * (r.inclusive ? 1 : 1 + r.gstRate / 100), 0);
  const [amount, setAmount] = useState('');
  const shown = amount || (returnValue ? returnValue.toFixed(2) : '');
  const ret = returnRows.filter((r) => Number(qty[r.productId]) > 0);
  const bad = returnRows.find((r) => (Number(qty[r.productId]) || 0) > r.accepted + 1e-9);
  return (
    <form action={formAction} noValidate className="space-y-4"
      onSubmit={(e) => {
        const fd = new FormData(e.currentTarget);
        const msg = !vendorId ? t('purchasing.f.chooseVendor') : !(Number(shown) > 0) ? t('purchasing.f.enterAmount') : String(fd.get('reason') ?? '').trim().length < 3 ? t('purchasing.f.writeReason')
          : bad ? t('purchasing.f.onlyAccepted', { name: bad.name, qty: `${fmtQty(bad.accepted)} ${bad.unit}` }) : null;
        if (msg) { e.preventDefault(); toast.warning(msg); }
      }}>
      <input type="hidden" name="key" value={idemKey} />
      <input type="hidden" name="vendorId" value={vendorId ?? ''} />
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="amount" value={shown} />
      {receiptId && <input type="hidden" name="receiptId" value={receiptId} />}
      <input type="hidden" name="lines" value={JSON.stringify(ret.map((r) => ({ productId: r.productId, unitId: r.unitId, qty: qty[r.productId] })))} />
      {state?.error && <Alert title={t('purchasing.f.notSaved')}>{state.error}</Alert>}
      <Panel>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Label htmlFor="vendorSel" req>{t('purchasing.f.vendor')}</Label>
            <select id="vendorSel" value={vendorId ?? ''} disabled={!!receiptId || !!billId} className={inputClass()} onChange={(e) => { window.location.search = e.target.value ? `?vendor=${e.target.value}` : ''; }}>
              <option value="">{t('purchasing.f.choose')}</option>{vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
          </div>
          <div role="radiogroup" aria-label={t('purchasing.f.noteType')} className="grid grid-cols-2 gap-2 sm:col-span-2">
            {([['debit', t('purchasing.f.debitNote'), t('purchasing.f.debitHint')], ['credit', t('purchasing.f.creditNote'), t('purchasing.f.creditHint')]] as const).map(([k, l, hint]) => (
              <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)} disabled={ret.length > 0 && k === 'credit'}
                className={cx('min-h-16 rounded-2xl border p-3 text-left transition disabled:opacity-40', kind === k ? 'border-brand-600 bg-brand-50 ring-2 ring-brand-200' : 'border-line bg-white')}>
                <span className="block font-semibold text-brand-800">{l}</span><span className="text-sm text-muted">{hint}</span></button>
            ))}
          </div>
          <div><Label htmlFor="amt" req>{t('purchasing.f.amountWithGst')}</Label>
            <input id="amt" type="number" inputMode="decimal" min={0} step="0.01" value={shown} onChange={(e) => setAmount(e.target.value)} className={cx(inputClass(), 'text-lg font-semibold')} /></div>
          {kind === 'credit' && <div><Label htmlFor="vendorNoteNo">{t('purchasing.f.vendorNoteNo')}</Label><input id="vendorNoteNo" name="vendorNoteNo" maxLength={40} className={inputClass()} /></div>}
          <div className="sm:col-span-2"><Label htmlFor="invoiceId">{t('purchasing.f.againstBill')}</Label>
            <select id="invoiceId" name="invoiceId" defaultValue={billId ?? ''} className={inputClass()}>
              <option value="">{t('purchasing.f.notAgainstBill')}</option>
              {bills.map((b) => <option key={b.id} value={b.id}>{b.vendorInvoiceNo} · {t('purchasing.f.pendingAmt', { amount: money(b.outstanding) })}</option>)}
            </select></div>
          <div className="sm:col-span-2"><Label htmlFor="reason" req>{t('purchasing.f.reason')}</Label>
            <input id="reason" name="reason" maxLength={500} className={inputClass()} placeholder={ret.length ? t('purchasing.f.egReturned') : t('purchasing.f.egRate')} /></div>
        </div>
      </Panel>
      {returnRows.length > 0 && (
        <Panel>
          <p className="mb-1 font-semibold">{t('purchasing.f.returnGoods')} <span className="font-normal text-muted">{t('purchasing.f.optionalP')}</span></p>
          <p className="mb-3 text-sm text-muted">{t('purchasing.f.returnLeaves')}</p>
          <ul className="divide-y divide-line rounded-2xl border border-line">
            {returnRows.map((r) => (
              <li key={r.productId} className="flex flex-wrap items-center gap-3 p-3">
                <div className="min-w-[10rem] flex-1"><p className="truncate font-semibold">{r.name}</p><p className="text-sm text-muted">{t('purchasing.f.acceptedLower', { qty: `${fmtQty(r.accepted)} ${r.unit}` })} · ₹{r.rate}/{r.unit} + {r.gstRate}%</p></div>
                <input type="number" inputMode="decimal" min={0} step="any" aria-label={t('purchasing.f.returnN', { name: r.name })} placeholder="0" value={qty[r.productId] ?? ''}
                  onChange={(e) => { setQty({ ...qty, [r.productId]: e.target.value }); setAmount(''); setKind('debit'); }}
                  className={cx(inputClass((Number(qty[r.productId]) || 0) > r.accepted), 'ml-auto max-w-28 text-right')} />
              </li>
            ))}
          </ul>
        </Panel>
      )}
      <StickySubmit><SubmitButton full variant="accent">{Number(shown) > 0 ? t(kind === 'debit' ? 'purchasing.f.saveDebitOf' : 'purchasing.f.saveCreditOf', { amount: money(Number(shown)) }) : t(kind === 'debit' ? 'purchasing.f.saveDebit' : 'purchasing.f.saveCredit')}</SubmitButton></StickySubmit>
    </form>
  );
}

// ---------- notifications ----------
export function MarkAllRead({ action }: { action: Action }) {
  const t = useT();
  const [state, formAction] = useActionState(action, undefined);
  useFeedback(state);
  return <form action={formAction}><SubmitButton variant="secondary" pendingLabel={t('purchasing.f.marking')}><Icon name="check" className="h-5 w-5" />{t('purchasing.f.markAllRead')}</SubmitButton></form>;
}
