'use client';
// Stock entry forms, built for phones: items as cards, big inputs, a searchable item sheet,
// live unit conversion and stock checks. The server re-checks everything; these checks only help.
import { useRouter } from 'next/navigation';
import { useActionState, useEffect, useMemo, useRef, useState } from 'react';
import type { FormState } from '@/lib/forms';
import { dateLocale } from '@/lib/i18n';
import { useT } from '@/lib/i18n/client';
import type { CatalogItem, Location } from '@/lib/inventory';
import { fmtQty } from '@/lib/units';
import { useFormStatus } from 'react-dom';
import { ConfirmDialog, SubmitButton, toast, useOnline } from './client';
import { Icon } from './icon';
import { Alert, Badge, EmptyState, Spinner, cx, inputClass } from './ui';

type Kind = 'in' | 'out' | 'transfer' | 'adjust';
type Line = { uid: string; productId: string; unitId: string; qty: string; unitCost: string; batchNo: string; expiryDate: string; direction: 'in' | 'out' };
type Balances = Record<string, Record<string, number>>; // locKey → productId → qty in stock unit

const money = (n: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(n);
let uidSeq = 0;
const uid = () => `l${++uidSeq}`;

function useServerFeedback(state: FormState) {
  useEffect(() => { if (state?.error) toast.error(state.error); }, [state]);
}

export function MovementForm({ action, kind, idemKey, locations, destinations = [], catalog, balances, reasons, defaultLocation, submitLabel, opening, extra = {} }: {
  action: (s: FormState, fd: FormData) => Promise<FormState>;
  kind: Kind; idemKey: string; locations: Location[]; destinations?: Location[]; catalog: CatalogItem[]; balances: Balances;
  reasons?: string[]; defaultLocation?: string; submitLabel: string; opening?: boolean; extra?: Record<string, string>;
}) {
  const t = useT();
  const [state, formAction] = useActionState(action, undefined);
  useServerFeedback(state);
  const [location, setLocation] = useState(defaultLocation ?? locations[0]?.key ?? '');
  const [toLocation, setToLocation] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [picking, setPicking] = useState(false);
  const [tried, setTried] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const byId = useMemo(() => new Map(catalog.map((c) => [c.id, c])), [catalog]);
  const avail = balances[location] ?? {};
  const needsStock = kind === 'out' || kind === 'transfer';

  const add = (p: CatalogItem) => {
    if (lines.some((l) => l.productId === p.id) && kind !== 'in') { toast.info(t('stock.form.alreadyInList', { name: p.name })); return; }
    const unit = kind === 'in' ? p.units.find((u) => u.id === p.defaultUnitId) ?? p.units[0] : p.units[0];
    setLines((ls) => [...ls, { uid: uid(), productId: p.id, unitId: unit.id, qty: '', unitCost: fmtQty((p.defaultCost * unit.factor).toFixed(2)),
      batchNo: '', expiryDate: '', direction: 'out' }]);
    setPicking(false);
  };
  const set = (u: string, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.uid === u ? { ...l, ...patch } : l)));

  const problems = (l: Line): string | null => {
    const p = byId.get(l.productId)!;
    const unit = p.units.find((u) => u.id === l.unitId)!;
    const q = Number(l.qty);
    if (!l.qty || !Number.isFinite(q) || q <= 0) return t('stock.form.enterQty');
    if (kind === 'in') {
      if (l.unitCost === '' || Number(l.unitCost) < 0) return t('stock.form.enterCost');
      if (p.trackBatches && !l.batchNo.trim()) return t('stock.form.batchNeeded');
      if (p.trackExpiry && !l.expiryDate) return t('stock.form.expiryNeeded');
    }
    if ((needsStock || (kind === 'adjust' && l.direction === 'out')) && q * unit.factor > (avail[p.id] ?? 0) + 1e-9) {
      return t('stock.form.onlyAvailable', { qty: fmtQty(avail[p.id] ?? 0), unit: p.stockUnit });
    }
    return null;
  };
  const total = kind === 'in' ? lines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.unitCost) || 0), 0) : 0;
  const payload = JSON.stringify(lines.map((l) => ({ productId: l.productId, unitId: l.unitId, qty: l.qty, unitCost: l.unitCost,
    batchNo: l.batchNo, expiryDate: l.expiryDate, direction: l.direction })));

  return (
    <form ref={formRef} action={formAction} noValidate className="space-y-4"
      onSubmit={(e) => {
        setTried(true);
        const bad = lines.find((l) => problems(l));
        const msg = !location ? t('stock.form.chooseLocation') : kind === 'transfer' && !toLocation ? t('stock.form.chooseDestination')
          : !lines.length ? t('stock.form.addOne') : bad ? `${byId.get(bad.productId)?.name}: ${problems(bad)}` : null;
        if (msg) { e.preventDefault(); toast.warning(msg); formRef.current?.querySelector('[data-bad="true"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      }}>
      <input type="hidden" name="key" value={idemKey} />
      <input type="hidden" name="lines" value={payload} />
      {opening && <input type="hidden" name="opening" value="on" />}
      {Object.entries(extra).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {state?.error && <Alert title={t('stock.form.notSaved')}>{state.error}</Alert>}

      <section className="rounded-2xl border border-line bg-white p-4 shadow-card sm:p-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="location" className="mb-1.5 block font-semibold">{kind === 'transfer' ? t('stock.form.from') : kind === 'in' ? t('stock.form.goesInto') : t('stock.form.location')} <span className="text-red-600">*</span></label>
            <select id="location" name="location" value={location} onChange={(e) => setLocation(e.target.value)} className={inputClass(tried && !location)}>
              {locations.map((l) => <option key={l.key} value={l.key}>{l.type === 'warehouse' ? '🏭' : '🛒'} {l.name}</option>)}
            </select>
          </div>
          {kind === 'transfer' && (
            <div>
              <label htmlFor="toLocation" className="mb-1.5 block font-semibold">{t('stock.form.to')} <span className="text-red-600">*</span></label>
              <select id="toLocation" name="toLocation" value={toLocation} onChange={(e) => setToLocation(e.target.value)} className={inputClass(tried && !toLocation)}>
                <option value="">{t('stock.form.choose')}</option>
                {destinations.filter((d) => d.key !== location).map((l) => <option key={l.key} value={l.key}>{l.type === 'warehouse' ? '🏭' : '🛒'} {l.name}</option>)}
              </select>
            </div>
          )}
          {reasons && (
            <div>
              <label htmlFor="reason" className="mb-1.5 block font-semibold">{t('stock.form.reason')} <span className="text-red-600">*</span></label>
              <select id="reason" name="reason" defaultValue="" className={inputClass()}>
                <option value="" disabled>{t('stock.form.choose')}</option>
                {reasons.map((r) => <option key={r} value={r}>{t.dyn(`stock.reason.${r}`, r)}</option>)}
              </select>
            </div>
          )}
          {(kind === 'in' || kind === 'transfer') && (
            <div>
              <label htmlFor="reference" className="mb-1.5 block font-semibold">{kind === 'in' ? t('stock.form.billNo') : t('stock.form.challanNo')}</label>
              <input id="reference" name="reference" maxLength={60} className={inputClass()} placeholder={t('stock.form.optional')} />
            </div>
          )}
        </div>
      </section>

      <section aria-labelledby="items-h" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="items-h" className="font-display text-lg font-bold text-brand-800">{t('stock.form.items')} <span className="text-muted">({lines.length})</span></h2>
          {lines.length > 0 && <button type="button" onClick={() => setPicking(true)} className="inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 font-semibold text-brand-700 hover:bg-brand-50"><Icon name="plus" className="h-5 w-5" />{t('stock.form.addItem')}</button>}
        </div>
        {lines.length === 0 ? (
          <EmptyState icon="box" title={t('stock.form.noItems')} action={
            <button type="button" onClick={() => setPicking(true)} className="inline-flex min-h-12 items-center gap-2 rounded-full bg-saffron-500 px-6 font-semibold text-brand-900 shadow-card active:scale-95"><Icon name="plus" className="h-5 w-5" />{t('stock.form.addItem')}</button>
          }>{t(kind === 'in' ? 'stock.form.tapReceiving' : kind === 'transfer' ? 'stock.form.tapSending' : 'stock.form.tapRecording')}</EmptyState>
        ) : (
          <ul className="space-y-3">
            {lines.map((l, i) => {
              const p = byId.get(l.productId)!;
              const unit = p.units.find((u) => u.id === l.unitId)!;
              const prob = tried ? problems(l) : null;
              const stockQty = (Number(l.qty) || 0) * unit.factor;
              const have = avail[p.id] ?? 0;
              return (
                <li key={l.uid} data-bad={!!prob} className={cx('animate-fade-up rounded-2xl border bg-white p-4 shadow-card', prob ? 'border-red-300 animate-shake' : 'border-line')}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-display font-bold text-brand-800 [overflow-wrap:anywhere]"><span className="text-muted">{i + 1}.</span> {p.name}</p>
                      <p className="text-sm text-muted">{p.sku}{kind !== 'in' && <> · {t('stock.form.available')} <strong className={have > 0 ? 'text-brand-700' : 'text-red-600'}>{fmtQty(have)} {p.stockUnit}</strong></>}</p>
                    </div>
                    <button type="button" onClick={() => setLines((ls) => ls.filter((x) => x.uid !== l.uid))} aria-label={t('stock.form.remove', { name: p.name })}
                      className="-mr-1 -mt-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-stone-500 hover:bg-red-50 hover:text-red-600"><Icon name="trash" className="h-5 w-5" /></button>
                  </div>

                  {kind === 'adjust' && (
                    <div role="radiogroup" aria-label={t('stock.form.addOrRemove')} className="mt-3 grid grid-cols-2 gap-2">
                      {(['in', 'out'] as const).map((d) => (
                        <button key={d} type="button" role="radio" aria-checked={l.direction === d} onClick={() => set(l.uid, { direction: d })}
                          className={cx('min-h-11 rounded-full border font-semibold transition', l.direction === d
                            ? (d === 'in' ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-red-600 bg-red-600 text-white') : 'border-line bg-white text-stone-700')}>
                          {d === 'in' ? t('stock.form.addStock') : t('stock.form.removeStock')}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="mt-3 grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2">
                    <div>
                      <label htmlFor={`q-${l.uid}`} className="mb-1 block text-sm font-semibold">{t('stock.form.quantity')}</label>
                      <input id={`q-${l.uid}`} type="number" inputMode="decimal" min={0} step="any" value={l.qty} placeholder="0"
                        onChange={(e) => set(l.uid, { qty: e.target.value })} aria-invalid={!!prob} className={cx(inputClass(!!prob), 'text-lg font-semibold')} />
                    </div>
                    <div>
                      <label htmlFor={`u-${l.uid}`} className="mb-1 block text-sm font-semibold">{t('stock.form.unit')}</label>
                      <select id={`u-${l.uid}`} value={l.unitId} className={inputClass()}
                        onChange={(e) => {
                          const nu = p.units.find((u) => u.id === e.target.value)!;
                          set(l.uid, { unitId: nu.id, unitCost: kind === 'in' ? fmtQty(((Number(l.unitCost) || 0) / unit.factor * nu.factor).toFixed(2)) : l.unitCost });
                        }}>
                        {p.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                      </select>
                    </div>
                    {kind === 'in' && (
                      <div className="col-span-2">
                        <label htmlFor={`c-${l.uid}`} className="mb-1 block text-sm font-semibold">{t('stock.form.costPer', { unit: unit.name })}</label>
                        <input id={`c-${l.uid}`} type="number" inputMode="decimal" min={0} step="any" value={l.unitCost}
                          onChange={(e) => set(l.uid, { unitCost: e.target.value })} className={inputClass()} />
                      </div>
                    )}
                    {kind === 'in' && (p.trackBatches || p.trackExpiry) && (
                      <>
                        <div>
                          <label htmlFor={`b-${l.uid}`} className="mb-1 block text-sm font-semibold">{t('stock.form.batchNo')}{p.trackBatches && <span className="text-red-600"> *</span>}</label>
                          <input id={`b-${l.uid}`} value={l.batchNo} maxLength={40} onChange={(e) => set(l.uid, { batchNo: e.target.value.toUpperCase() })} className={cx(inputClass(), 'uppercase')} />
                        </div>
                        <div>
                          <label htmlFor={`e-${l.uid}`} className="mb-1 block text-sm font-semibold">{t('stock.form.expiry')}{p.trackExpiry && <span className="text-red-600"> *</span>}</label>
                          <input id={`e-${l.uid}`} type="date" value={l.expiryDate} onChange={(e) => set(l.uid, { expiryDate: e.target.value })} className={inputClass()} />
                        </div>
                      </>
                    )}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
                    {unit.factor !== 1 && Number(l.qty) > 0 ? <span className="text-muted">= {fmtQty(stockQty)} {p.stockUnit}</span> : <span />}
                    {kind === 'in' && Number(l.qty) > 0 && <span className="font-semibold text-brand-800">{money((Number(l.qty) || 0) * (Number(l.unitCost) || 0))}</span>}
                  </div>
                  {prob && <p role="alert" className="mt-2 flex items-start gap-1.5 text-sm font-medium text-red-700"><Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />{prob}</p>}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="rounded-2xl border border-line bg-white p-4 shadow-card sm:p-5">
        <label htmlFor="notes" className="mb-1.5 block font-semibold">{t('stock.form.note')} {kind === 'adjust' && <span className="text-red-600">*</span>}</label>
        <textarea id="notes" name="notes" rows={2} maxLength={1000} className={cx(inputClass(), 'min-h-20')}
          placeholder={kind === 'adjust' ? t('stock.form.whyAdjust') : t('stock.form.optional')} />
      </section>

      <div className="form-actions space-y-2">
        {kind === 'in' && total > 0 && <p className="text-center font-semibold text-brand-800">{t('stock.form.totalValue', { amount: money(total) })}</p>}
        <SubmitButton full variant={kind === 'adjust' ? 'primary' : 'accent'}>{submitLabel}</SubmitButton>
      </div>

      <ItemPicker open={picking} onClose={() => setPicking(false)} catalog={catalog} onPick={add}
        avail={kind === 'in' ? undefined : avail} onlyInStock={needsStock} />
    </form>
  );
}

/** Bottom sheet on phones, centred dialog on larger screens: search and tap an item. */
export function ItemPicker({ open, onClose, catalog, onPick, avail, onlyInStock }: {
  open: boolean; onClose: () => void; catalog: CatalogItem[]; onPick: (p: CatalogItem) => void; avail?: Record<string, number>; onlyInStock?: boolean;
}) {
  const t = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const [q, setQ] = useState('');
  useEffect(() => {
    const d = ref.current; if (!d) return;
    if (open && !d.open) { d.showModal(); setQ(''); }
    if (!open && d.open) d.close();
  }, [open]);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const list = catalog
    .filter((c) => !onlyInStock || (avail?.[c.id] ?? 0) > 0)
    .filter((c) => words.every((w) => `${c.name} ${c.sku}`.toLowerCase().includes(w)));
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => { if (e.target === ref.current) onClose(); }}
      className="mb-0 mt-auto max-h-[85dvh] w-full max-w-none rounded-t-3xl border-0 bg-white p-0 text-ink shadow-lift sm:m-auto sm:max-h-[80dvh] sm:max-w-lg sm:rounded-3xl">
      <div className="flex max-h-[85dvh] flex-col sm:max-h-[80dvh]">
        <div className="border-b border-line p-4">
          <div className="mx-auto mb-3 h-1.5 w-12 rounded-full bg-stone-300 sm:hidden" aria-hidden="true" />
          <div className="flex items-center justify-between gap-2">
            <h2 className="min-w-0 font-display text-lg font-bold text-brand-800">{t('stock.picker.title')}</h2>
            <button type="button" onClick={onClose} aria-label={t('common.close')} className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-stone-100"><Icon name="x" className="h-5 w-5" /></button>
          </div>
          <div className="relative mt-3">
            <Icon name="search" className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-stone-400" />
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('stock.picker.search')} aria-label={t('stock.picker.searchItems')}
              className={cx(inputClass(), 'rounded-full pl-11')} />
          </div>
        </div>
        <ul className="flex-1 overflow-y-auto overscroll-contain p-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]">
          {list.length === 0 && <li className="p-6 text-center text-muted">{onlyInStock ? t('stock.picker.noStock') : t('stock.picker.none')}</li>}
          {list.map((c) => (
            <li key={c.id}>
              <button type="button" onClick={() => onPick(c)} className="flex min-h-14 w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left hover:bg-brand-50 active:bg-brand-100">
                <span className="min-w-0"><span className="block font-semibold [overflow-wrap:anywhere]">{c.name}</span><span className="text-sm text-muted">{c.sku}</span></span>
                {avail ? <Badge tone={(avail[c.id] ?? 0) > 0 ? 'green' : 'gray'}>{fmtQty(avail[c.id] ?? 0)} {c.stockUnit}</Badge> : <Icon name="plus" className="h-5 w-5 shrink-0 text-brand-600" />}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </dialog>
  );
}

// ---------- physical count ----------
type CountRow = { id: string; name: string; sku: string; stockUnit: string; expected: number; units: CatalogItem['units'] };

/**
 * Blind count by default (staff do not see the expected quantity). Typed counts are kept as a draft on
 * this phone so a dropped connection or closed tab loses nothing. The draft is NOT sent until Submit.
 */
export function CountForm({ action, idemKey, locations, location, rows, showExpected, draftKey }: {
  action: (s: FormState, fd: FormData) => Promise<FormState>; idemKey: string; locations: Location[]; location: string;
  rows: CountRow[]; showExpected: boolean; draftKey: string;
}) {
  const t = useT();
  const router = useRouter();
  const [state, formAction] = useActionState(action, undefined);
  useServerFeedback(state);
  const storeKey = `count-draft:${draftKey}:${location}`;
  const [counts, setCounts] = useState<Record<string, { qty: string; unitId: string }>>({});
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [confirm, setConfirm] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  // Restore the draft after hydration (localStorage is not available on the server).
  useEffect(() => {
    try {
      const raw = localStorage.getItem(storeKey);
      if (raw) {
        const d = JSON.parse(raw) as { counts: typeof counts; at: string };
        // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time restore from browser storage
        setCounts(d.counts); setSavedAt(d.at);
      }
    } catch { /* corrupt draft: ignore */ }
  }, [storeKey]);
  const update = (id: string, patch: Partial<{ qty: string; unitId: string }>, defUnit: string) => {
    setCounts((c) => {
      const next = { ...c, [id]: { qty: c[id]?.qty ?? '', unitId: c[id]?.unitId ?? defUnit, ...patch } };
      const at = new Date().toLocaleTimeString(dateLocale(t.locale), { hour: 'numeric', minute: '2-digit' });
      try { localStorage.setItem(storeKey, JSON.stringify({ counts: next, at })); setSavedAt(at); } catch { /* storage full */ }
      return next;
    });
  };
  const entered = Object.entries(counts).filter(([, v]) => v.qty !== '' && Number(v.qty) >= 0);
  const lines = JSON.stringify(entered.map(([productId, v]) => ({ productId, unitId: v.unitId, counted: v.qty })));
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = rows.filter((r) => words.every((w) => `${r.name} ${r.sku}`.toLowerCase().includes(w)));

  useEffect(() => { if (state?.error) formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, [state]);

  return (
    <form ref={formRef} action={formAction} noValidate className="space-y-4"
      onSubmit={(e) => { if (!entered.length) { e.preventDefault(); toast.warning(t('stock.countForm.enterOne')); } }}>
      <input type="hidden" name="key" value={idemKey} />
      <input type="hidden" name="lines" value={lines} />
      <input type="hidden" name="location" value={location} />
      {state?.error && <Alert title={t('stock.countForm.notSubmitted')}>{state.error} {t('stock.countForm.stillSaved')}</Alert>}

      <section className="space-y-3 rounded-2xl border border-line bg-white p-4 shadow-card sm:p-5">
        <div>
          <label htmlFor="count-loc" className="mb-1.5 block font-semibold">{t('stock.form.location')}</label>
          <select id="count-loc" value={location} className={inputClass()} onChange={(e) => router.push(`/stock/count?location=${encodeURIComponent(e.target.value)}`)}>
            {locations.map((l) => <option key={l.key} value={l.key}>{l.type === 'warehouse' ? '🏭' : '🛒'} {l.name}</option>)}
          </select>
        </div>
        <div className="relative">
          <Icon name="search" className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-stone-400" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('stock.countForm.find')} aria-label={t('stock.countForm.find')} className={cx(inputClass(), 'rounded-full pl-11')} />
        </div>
        {savedAt ? (
          <p role="status" className="flex items-start gap-2 rounded-xl bg-saffron-50 px-3 py-2 text-sm font-medium text-saffron-700">
            <Icon name="info" className="mt-0.5 h-4 w-4 shrink-0" />{entered.length === 1 ? t('stock.countForm.draftOne', { time: savedAt }) : t('stock.countForm.draft', { time: savedAt, count: entered.length })}
          </p>
        ) : <p className="text-sm text-muted">{t('stock.countForm.intro')}{!showExpected && ` ${t('stock.countForm.blind')}`}</p>}
      </section>

      {rows.length === 0 ? <EmptyState icon="count" title={t('stock.countForm.nothing')}>{t('stock.countForm.addFirst')}</EmptyState> : (
        <ul className="space-y-2">
          {shown.map((r) => {
            const c = counts[r.id];
            const unitId = c?.unitId ?? r.units[0].id;
            const unit = r.units.find((u) => u.id === unitId) ?? r.units[0];
            const countedStock = c?.qty !== undefined && c.qty !== '' ? Number(c.qty) * unit.factor : null;
            const diff = countedStock !== null ? countedStock - r.expected : null;
            return (
              <li key={r.id} className={cx('rounded-2xl border bg-white p-3 shadow-card transition', countedStock !== null ? 'border-brand-300' : 'border-line')}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold [overflow-wrap:anywhere]">{r.name}</p>
                    <p className="text-xs text-muted">{r.sku}{showExpected && <> · {t('stock.countForm.system', { qty: fmtQty(r.expected), unit: r.stockUnit })}</>}</p>
                  </div>
                  {countedStock !== null && <Icon name="check" className="h-5 w-5 shrink-0 text-emerald-600" />}
                </div>
                <div className="mt-2 grid grid-cols-[minmax(0,1fr)_minmax(0,9rem)] gap-2">
                  <input type="number" inputMode="decimal" min={0} step="any" aria-label={t('stock.countForm.counted', { name: r.name })} placeholder={t('stock.countForm.count')}
                    value={c?.qty ?? ''} onChange={(e) => update(r.id, { qty: e.target.value }, r.units[0].id)} className={cx(inputClass(), 'text-lg font-semibold')} />
                  <select aria-label={t('stock.countForm.unitFor', { name: r.name })} value={unitId} onChange={(e) => update(r.id, { unitId: e.target.value }, r.units[0].id)} className={inputClass()}>
                    {r.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                  </select>
                </div>
                {showExpected && diff !== null && Math.abs(diff) > 1e-9 && (
                  <p className={cx('mt-1.5 text-sm font-semibold', diff < 0 ? 'text-red-700' : 'text-emerald-700')}>
                    {t(diff < 0 ? 'stock.countForm.short' : 'stock.countForm.extra', { qty: fmtQty(Math.abs(diff)), unit: r.stockUnit })}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <section className="rounded-2xl border border-line bg-white p-4 shadow-card">
        <label htmlFor="notes" className="mb-1.5 block font-semibold">{t('stock.form.note')}</label>
        <textarea id="notes" name="notes" rows={2} maxLength={1000} className={cx(inputClass(), 'min-h-20')} placeholder={t('stock.countForm.notePlaceholder')} />
      </section>

      <div className="form-actions flex gap-2">
        {entered.length > 0 && (
          <button type="button" onClick={() => { localStorage.removeItem(storeKey); setCounts({}); setSavedAt(null); toast.info(t('stock.countForm.cleared')); }}
            className="min-h-12 shrink-0 rounded-full border border-line bg-white px-4 font-semibold text-stone-700">{t('stock.countForm.clear')}</button>
        )}
        <CountSubmit n={entered.length} onAsk={() => entered.length ? setConfirm(true) : toast.warning(t('stock.countForm.enterOne'))} />
      </div>
      <ConfirmDialog open={confirm} onClose={() => setConfirm(false)} title={entered.length === 1 ? t('stock.countForm.confirmOne') : t('stock.countForm.confirm', { count: entered.length })}
        message={t('stock.countForm.confirmBody')}
        confirmLabel={t('stock.countForm.submit')} onConfirm={() => {
          // The draft is cleared only after the server confirms (the page moves to the posted entry).
          sessionStorage.setItem('count-submitted', storeKey);
          formRef.current?.requestSubmit();
        }} />
    </form>
  );
}

function CountSubmit({ n, onAsk }: { n: number; onAsk: () => void }) {
  const t = useT();
  const { pending } = useFormStatus();
  const online = useOnline();
  return (
    <button type="button" onClick={onAsk} disabled={pending || !online} aria-busy={pending}
      className="inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-full bg-saffron-500 px-5 font-semibold text-brand-900 shadow-card transition active:scale-[0.98] disabled:bg-stone-300 disabled:text-stone-600">
      {pending ? <><Spinner className="h-5 w-5" />{t('stock.countForm.submitting')}</> : !online ? <><Icon name="wifiOff" className="h-5 w-5" />{t('stock.countForm.noInternet')}</> : t('stock.countForm.submitN', { count: n })}
    </button>
  );
}

/** Clears a submitted count draft once the server has confirmed it. Rendered on the posted entry page. */
export function ClearCountDraft() {
  useEffect(() => {
    const k = sessionStorage.getItem('count-submitted');
    if (k) { localStorage.removeItem(k); sessionStorage.removeItem('count-submitted'); }
  }, []);
  return null;
}

/** Toast after a successful post (the page shows the saved entry). */
export function PostedToast({ text }: { text: string }) {
  useEffect(() => { toast.success(text); }, [text]);
  return null;
}

/** Reverse a posted entry: needs a reason, asks for confirmation, idempotent. */
export function ReverseForm({ action, movementId, idemKey, number }: {
  action: (s: FormState, fd: FormData) => Promise<FormState>; movementId: string; idemKey: string; number: string;
}) {
  const t = useT();
  const [state, formAction] = useActionState(action, undefined);
  useServerFeedback(state);
  return (
    <form action={formAction} className="space-y-3">
      <input type="hidden" name="movementId" value={movementId} />
      <input type="hidden" name="key" value={idemKey} />
      {state?.error && <Alert>{state.error}</Alert>}
      <div>
        <label htmlFor="rev-notes" className="mb-1.5 block font-semibold">{t('stock.reverse.why')} <span className="text-red-600">*</span></label>
        <textarea id="rev-notes" name="notes" rows={2} required minLength={3} maxLength={1000} className={cx(inputClass(), 'min-h-20')} placeholder={t('stock.reverse.placeholder')} />
      </div>
      <SubmitButton variant="danger" confirm={t('stock.reverse.confirm', { number })} confirmLabel={t('stock.reverse.yes')}>
        <Icon name="refresh" className="h-5 w-5" />{t('stock.reverse.button')}
      </SubmitButton>
    </form>
  );
}
