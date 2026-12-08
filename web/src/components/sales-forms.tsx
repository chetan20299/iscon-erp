'use client';
// Phase 6 forms, phone first: daily sales for an outlet (every menu item on one screen), a recipe editor
// with live cost, CSV import and POS keys. The server re-checks every number.
import { useActionState, useEffect, useState } from 'react';
import type { FormState } from '@/lib/forms';
import { useT } from '@/lib/i18n/client';
import { lineGst } from '@/lib/gst';
import type { CatalogItem } from '@/lib/inventory';
import { fmtQty } from '@/lib/units';
import { SubmitButton, toast } from './client';
import { Icon } from './icon';
import { ItemPicker } from './stock-forms';
import { Alert, EmptyState, cx, inputClass } from './ui';

type Action = (s: FormState, fd: FormData) => Promise<FormState>;
const money = (n: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
const r2 = (n: number) => Math.round(n * 100) / 100;
let seq = 0;
const uid = () => `s${++seq}`;

function useFeedback(state: FormState) {
  useEffect(() => { if (state?.error) toast.error(state.error); else if (state?.ok) toast.success(state.ok); }, [state]);
}
const Label = ({ htmlFor, children, req }: { htmlFor: string; children: React.ReactNode; req?: boolean }) =>
  <label htmlFor={htmlFor} className="mb-1.5 block font-semibold">{children}{req && <span className="text-red-600"> *</span>}</label>;
const Panel = ({ children, className }: { children: React.ReactNode; className?: string }) =>
  <section className={cx('rounded-2xl border border-line bg-white p-4 shadow-card sm:p-5', className)}>{children}</section>;
const Sticky = ({ children }: { children: React.ReactNode }) =>
  <div className="form-actions space-y-2">{children}</div>;

// ---------- daily sales ----------
export type MenuItem = { id: string; name: string; unit: string; price: number; gstRate: number; hasRecipe: boolean };
const PAY = [['cash', 'sales.cash'], ['upi', 'sales.upi'], ['card', 'sales.card'], ['other', 'sales.other']] as const;

export function SalesForm({ action, idemKey, outlets, outletId: initial, menu, today, entered, inclusive = true }: {
  action: Action; idemKey: string; outlets: { id: string; name: string }[]; outletId?: string; menu: MenuItem[]; today: string;
  /** Menu prices include GST (the business's GST mode); otherwise GST is added on top, as the server does. */
  inclusive?: boolean;
  /** Entries already saved, "outletId|date" → numbers, to warn before a double entry. */
  entered: Record<string, string[]>;
}) {
  const t = useT();
  const [state, formAction] = useActionState(action, undefined);
  useFeedback(state);
  const [outletId, setOutletId] = useState(initial || outlets[0]?.id || '');
  const [date, setDate] = useState(today);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [discount, setDiscount] = useState('');
  const [pay, setPay] = useState<Record<string, string>>({});
  const gst = menu.map((m) => lineGst(Number(qty[m.id]) || 0, m.price, m.gstRate, inclusive));
  const gross = r2(gst.reduce((a, t) => a + t.taxable + t.tax, 0));
  const tax = r2(gst.reduce((a, t) => a + t.tax, 0));
  const net = r2(gross - (Number(discount) || 0));
  const paid = r2(PAY.reduce((a, [k]) => a + (Number(pay[k]) || 0), 0));
  const left = r2(net - paid);
  const sold = menu.filter((m) => Number(qty[m.id]) > 0);
  const before = entered[`${outletId}|${date}`];
  const step = (id: string, d: number) => setQty((q) => ({ ...q, [id]: String(Math.max(0, (Number(q[id]) || 0) + d)) }));
  return (
    <form action={formAction} noValidate className="space-y-4"
      onSubmit={(e) => {
        const msg = !outletId ? t('err.sales.chooseOutlet') : !sold.length ? t('err.sales.enterOne')
          : Number(discount) > gross ? t('sales.form.discountTooMuch')
          : Math.abs(left) > 0.005 ? t('sales.form.mustAdd', { net: money(net), diff: left > 0 ? t('sales.form.missing', { amount: money(left) }) : t('sales.form.tooMuch', { amount: money(-left) }) }) : null;
        if (msg) { e.preventDefault(); toast.warning(msg); }
      }}>
      <input type="hidden" name="key" value={idemKey} />
      <input type="hidden" name="lines" value={JSON.stringify(sold.map((m) => ({ productId: m.id, qty: qty[m.id] })))} />
      {state?.error && <Alert title={t('sales.form.notSaved')}>{state.error}</Alert>}
      <Panel>
        <div className="grid gap-4 sm:grid-cols-2">
          <div><Label htmlFor="outletId" req>{t('sales.col.outlet')}</Label>
            <select id="outletId" name="outletId" value={outletId} onChange={(e) => setOutletId(e.target.value)} className={inputClass()}>
              {outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select></div>
          <div><Label htmlFor="businessDate" req>{t('sales.form.date')}</Label>
            <input id="businessDate" name="businessDate" type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} className={inputClass()} /></div>
        </div>
        {before && <p className="mt-3 flex items-start gap-1.5 text-sm font-semibold text-saffron-800"><Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0 [overflow-wrap:anywhere]">{t('sales.form.already', { numbers: before.join(', ') })}</span></p>}
      </Panel>

      <section aria-labelledby="menu-h" className="space-y-2">
        <h2 id="menu-h" className="font-display text-lg font-bold text-brand-800">{t('sales.form.soldToday')} <span className="text-muted">({sold.length})</span></h2>
        <ul className="grid gap-2 sm:grid-cols-2">
          {menu.map((m) => (
            <li key={m.id} className={cx('flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border bg-white p-3 shadow-card', Number(qty[m.id]) > 0 ? 'border-brand-300' : 'border-line')}>
              <div className="min-w-[9rem] flex-1">
                <label htmlFor={`q-${m.id}`} className="block font-semibold [overflow-wrap:anywhere]">{m.name}</label>
                <p className="text-sm text-muted">{money(m.price)} / {m.unit}{!inclusive && ` + ${m.gstRate}% GST`}{!m.hasRecipe && <span className="text-saffron-700"> · {t('sales.form.noRecipe')}</span>}</p>
              </div>
              <div className="ml-auto flex shrink-0 items-center gap-2">
              <button type="button" aria-label={t('sales.form.oneLess', { name: m.name })} onClick={() => step(m.id, -1)} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-line text-xl font-bold text-brand-700 active:scale-95">−</button>
              <input id={`q-${m.id}`} type="number" inputMode="decimal" min={0} step="any" value={qty[m.id] ?? ''} placeholder="0"
                onChange={(e) => setQty({ ...qty, [m.id]: e.target.value })} className={cx(inputClass(), 'px-2 text-center text-lg font-semibold')} style={{ width: '5rem' }} />
              <button type="button" aria-label={t('sales.form.oneMore', { name: m.name })} onClick={() => step(m.id, 1)} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-brand-700 text-xl font-bold text-white active:scale-95">+</button>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <Panel>
        <h2 className="mb-3 font-display text-lg font-bold text-brand-800">{t('sales.form.moneyReceived')}</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div><Label htmlFor="discount">{t('sales.discount')} ₹</Label>
            <input id="discount" name="discount" type="number" inputMode="decimal" min={0} step="0.01" value={discount} onChange={(e) => setDiscount(e.target.value)} placeholder="0" className={inputClass()} /></div>
          {PAY.map(([k, l]) => (
            <div key={k}><Label htmlFor={k}>{t(l)} ₹</Label>
              <input id={k} name={k} type="number" inputMode="decimal" min={0} step="0.01" value={pay[k] ?? ''} placeholder="0"
                onChange={(e) => setPay({ ...pay, [k]: e.target.value })} className={inputClass()} /></div>
          ))}
        </div>
        {left > 0.005 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {PAY.slice(0, 3).map(([k, l]) => (
              <button key={k} type="button" onClick={() => setPay({ ...pay, [k]: String(r2((Number(pay[k]) || 0) + left)) })}
                className="inline-flex min-h-11 items-center rounded-full border border-line bg-white px-4 text-sm font-semibold text-brand-700 active:scale-95">{t('sales.form.rest', { amount: money(left), mode: t(l) })}</button>
            ))}
          </div>
        )}
        <dl className="mt-4 space-y-1 text-sm">
          <div className="flex justify-between gap-3"><dt className="min-w-0 text-muted">{inclusive ? t('sales.form.atMenuInc') : t('sales.form.atMenuPlus')}</dt><dd className="shrink-0 tabular-nums">{money(gross)}</dd></div>
          <div className="flex justify-between gap-3"><dt className="min-w-0 text-muted">{inclusive ? t('sales.form.gstInside') : t('sales.form.gstAdded')}</dt><dd className="shrink-0 tabular-nums">{money(tax)}</dd></div>
          {Number(discount) > 0 && <div className="flex justify-between gap-3"><dt className="min-w-0 text-muted">{t('sales.discount')}</dt><dd className="shrink-0 tabular-nums">− {money(Number(discount))}</dd></div>}
          <div className="flex justify-between gap-3 font-display text-lg font-bold text-brand-800"><dt className="min-w-0">{t('sales.form.toMatch')}</dt><dd className="shrink-0 tabular-nums">{money(net)}</dd></div>
          <div className={cx('flex justify-between gap-3 font-semibold', Math.abs(left) > 0.005 ? 'text-red-700' : 'text-emerald-700')}>
            <dt className="min-w-0">{Math.abs(left) > 0.005 ? (left > 0 ? t('sales.form.notAccounted') : t('sales.form.enteredTooMuch')) : t('sales.form.matches')}</dt><dd className="shrink-0 tabular-nums">{money(Math.abs(left))}</dd></div>
        </dl>
        <div className="mt-4"><Label htmlFor="notes">{t('sales.form.note')}</Label><textarea id="notes" name="notes" rows={2} maxLength={1000} className={cx(inputClass(), 'min-h-16')} placeholder={t('sales.form.notePh')} /></div>
      </Panel>
      <Sticky><SubmitButton full variant="accent">{t('sales.form.save', { amount: net > 0 ? money(net) : '' }).trim()}</SubmitButton></Sticky>
    </form>
  );
}

// ---------- recipe editor ----------
export type RecipeLine = { productId: string; unitId: string; qty: string; wastage: string };

export function RecipeForm({ action, productId, unit, price, catalog, lines: initial, yieldQty, notes }: {
  action: Action; productId: string; unit: string; price: number | null; catalog: CatalogItem[]; lines: RecipeLine[]; yieldQty: number; notes: string;
}) {
  const t = useT();
  const [state, formAction] = useActionState(action, undefined);
  useFeedback(state);
  const [lines, setLines] = useState(() => initial.map((l) => ({ ...l, uid: uid() })));
  const [makes, setMakes] = useState(String(yieldQty));
  const [picking, setPicking] = useState(false);
  const byId = new Map(catalog.map((c) => [c.id, c]));
  const rows = lines.filter((l) => byId.has(l.productId)).map((l) => {
    const p = byId.get(l.productId)!; const u = p.units.find((x) => x.id === l.unitId) ?? p.units[0];
    const stockQty = (Number(l.qty) || 0) * u.factor * (1 + (Number(l.wastage) || 0) / 100);
    return { ...l, p, u, stockQty, cost: stockQty * p.defaultCost };
  });
  const perUnit = rows.reduce((a, r) => a + r.cost, 0) / (Number(makes) || 1);
  const margin = price && rows.length ? (price - perUnit) / price * 100 : null;
  const set = (u: string, patch: Partial<RecipeLine>) => setLines((ls) => ls.map((x) => (x.uid === u ? { ...x, ...patch } : x)));
  return (
    <form action={formAction} noValidate className="space-y-4"
      onSubmit={(e) => {
        const bad = rows.find((r) => !(Number(r.qty) > 0));
        const msg = !rows.length ? t('sales.rf.addOne') : bad ? t('sales.rf.qtyMore', { name: bad.p.name }) : !(Number(makes) > 0) ? t('sales.rf.enterMakes') : null;
        if (msg) { e.preventDefault(); toast.warning(msg); }
      }}>
      <input type="hidden" name="productId" value={productId} />
      <input type="hidden" name="lines" value={JSON.stringify(rows.map((r) => ({ productId: r.productId, unitId: r.u.id, qty: r.qty, wastage: r.wastage || '0' })))} />
      {state?.error && <Alert title={t('sales.form.notSaved')}>{state.error}</Alert>}
      <Panel>
        <div className="grid gap-4 sm:grid-cols-2">
          <div><Label htmlFor="yieldQty" req>{t('sales.rf.makes', { unit })}</Label>
            <input id="yieldQty" name="yieldQty" type="number" inputMode="decimal" min={0} step="any" value={makes} onChange={(e) => setMakes(e.target.value)} className={inputClass()} />
            <p className="mt-1 text-sm text-muted">{t('sales.rf.makesHint')}</p></div>
          <div className="rounded-2xl bg-brand-50/60 p-3">
            <p className="text-sm text-muted">{t('sales.rf.costPer', { unit })}</p>
            <p className="font-display text-2xl font-extrabold text-brand-800">{money(perUnit)}</p>
            {margin != null && <p className={cx('text-sm font-semibold', margin < 50 ? 'text-red-700' : 'text-emerald-700')}>{t('sales.rf.menuPrice', { price: money(price!), pct: margin.toFixed(0) })}</p>}
          </div>
        </div>
      </Panel>
      <section className="space-y-3" aria-labelledby="mat-h">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="mat-h" className="font-display text-lg font-bold text-brand-800">{t('sales.recipes.materials')} <span className="text-muted">({rows.length})</span></h2>
          {rows.length > 0 && <button type="button" onClick={() => setPicking(true)} className="inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 font-semibold text-brand-700 hover:bg-brand-50"><Icon name="plus" className="h-5 w-5" />{t('sales.rf.addMaterial')}</button>}
        </div>
        {!rows.length ? (
          <EmptyState icon="chef" title={t('sales.rf.noMaterials')} action={
            <button type="button" onClick={() => setPicking(true)} className="inline-flex min-h-12 items-center gap-2 rounded-full bg-saffron-500 px-6 font-semibold text-brand-900 shadow-card active:scale-95"><Icon name="plus" className="h-5 w-5" />{t('sales.rf.addMaterial')}</button>
          }>{t('sales.rf.noMaterialsBody')}</EmptyState>
        ) : (
          <ul className="space-y-3">
            {rows.map((r) => (
              <li key={r.uid} className="rounded-2xl border border-line bg-white p-4 shadow-card">
                <div className="flex items-start justify-between gap-2">
                  <p className="min-w-0 font-display font-bold text-brand-800 [overflow-wrap:anywhere]">{r.p.name}</p>
                  <button type="button" onClick={() => setLines((ls) => ls.filter((x) => x.uid !== r.uid))} aria-label={t('sales.rf.remove', { name: r.p.name })}
                    className="-mr-1 -mt-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-stone-500 hover:bg-red-50 hover:text-red-600"><Icon name="trash" className="h-5 w-5" /></button>
                </div>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  <div><label htmlFor={`q-${r.uid}`} className="mb-1 block text-sm font-semibold [overflow-wrap:anywhere]">{t('sales.rf.qty')}</label>
                    <input id={`q-${r.uid}`} type="number" inputMode="decimal" min={0} step="any" value={r.qty} placeholder="0" onChange={(e) => set(r.uid, { qty: e.target.value })} className={inputClass()} /></div>
                  <div><label htmlFor={`u-${r.uid}`} className="mb-1 block text-sm font-semibold [overflow-wrap:anywhere]">{t('sales.rf.unit')}</label>
                    <select id={`u-${r.uid}`} value={r.u.id} onChange={(e) => set(r.uid, { unitId: e.target.value })} className={inputClass()}>
                      {r.p.units.map((u) => <option key={u.id} value={u.id}>{u.code}</option>)}
                    </select></div>
                  <div><label htmlFor={`w-${r.uid}`} className="mb-1 block text-sm font-semibold [overflow-wrap:anywhere]">{t('sales.rf.loss')}</label>
                    <input id={`w-${r.uid}`} type="number" inputMode="decimal" min={0} max={100} step="any" value={r.wastage} placeholder="0" onChange={(e) => set(r.uid, { wastage: e.target.value })} className={inputClass()} /></div>
                </div>
                {r.stockQty > 0 && <p className="mt-2 text-right text-sm text-muted">= {fmtQty(r.stockQty)} {r.p.stockUnit} · {money(r.cost)}</p>}
              </li>
            ))}
          </ul>
        )}
      </section>
      <Panel>
        <Label htmlFor="notes">{t('sales.rf.method')}</Label>
        <textarea id="notes" name="notes" rows={3} maxLength={1000} defaultValue={notes} className={cx(inputClass(), 'min-h-20')} placeholder={t('sales.rf.optional')} />
      </Panel>
      <p className="text-sm text-muted">{t('sales.rf.versionNote')}</p>
      <Sticky><SubmitButton full variant="accent">{t('sales.rf.save')}</SubmitButton></Sticky>
      <ItemPicker open={picking} onClose={() => setPicking(false)} catalog={catalog}
        onPick={(p) => {
          if (lines.some((l) => l.productId === p.id)) { toast.info(t('sales.rf.already', { name: p.name })); return; }
          setLines((ls) => [...ls, { uid: uid(), productId: p.id, unitId: p.defaultUnitId, qty: '', wastage: '' }]);
          setPicking(false);
        }} />
    </form>
  );
}

// ---------- CSV import ----------
export function ImportForm({ action }: { action: Action }) {
  const t = useT();
  const [state, formAction] = useActionState(action, undefined);
  useFeedback(state);
  return (
    <form action={formAction} className="space-y-4" encType="multipart/form-data">
      {state?.error && <Alert title={t('sales.if.nothing')}>{state.error}</Alert>}
      <Panel>
        <Label htmlFor="file" req>{t('sales.if.file')}</Label>
        <input id="file" name="file" type="file" accept=".csv,text/csv" required
          className="block w-full rounded-xl border border-dashed border-stone-300 bg-white p-3 text-sm file:mr-3 file:rounded-full file:border-0 file:bg-brand-50 file:px-4 file:py-2 file:font-semibold file:text-brand-700" />
      </Panel>
      <SubmitButton full variant="accent" pendingLabel={t('sales.if.importing')}>{t('sales.importTitle')}</SubmitButton>
    </form>
  );
}

// ---------- POS key ----------
export function ApiKeyForm({ action, outlets }: { action: Action; outlets: { id: string; name: string }[] }) {
  const t = useT();
  const [state, formAction] = useActionState(action, undefined);
  useFeedback(state);
  const key = state?.data?.key;
  return (
    <form action={formAction} className="space-y-3">
      {state?.error && <Alert title={t('sales.key.notCreated')}>{state.error}</Alert>}
      {key && (
        <div className="space-y-2 rounded-2xl border border-emerald-200 bg-emerald-50 p-3">
          <p className="font-semibold text-emerald-800">{t('sales.key.copyNow')}</p>
          <code className="block break-all rounded-xl bg-white p-3 text-sm">{key}</code>
          <button type="button" onClick={() => navigator.clipboard.writeText(key).then(() => toast.success(t('sales.key.copied')))}
            className="inline-flex min-h-11 items-center rounded-full bg-brand-700 px-4 font-semibold text-white active:scale-95">{t('sales.key.copy')}</button>
        </div>
      )}
      <div><Label htmlFor="name" req>{t('sales.key.name')}</Label><input id="name" name="name" maxLength={80} placeholder={t('sales.key.namePh')} className={inputClass()} /></div>
      <fieldset>
        <legend className="mb-1.5 font-semibold">{t('sales.key.outlets')}</legend>
        <p className="mb-2 text-sm text-muted">{t('sales.key.tickNone')}</p>
        <div className="grid gap-2 sm:grid-cols-2">
          {outlets.map((o) => (
            <label key={o.id} className="flex min-h-11 items-center gap-2 rounded-xl border border-line bg-white px-3"><input type="checkbox" name="outletIds" value={o.id} className="h-5 w-5 accent-brand-700" />{o.name}</label>
          ))}
        </div>
      </fieldset>
      <SubmitButton>{t('sales.key.create')}</SubmitButton>
    </form>
  );
}
