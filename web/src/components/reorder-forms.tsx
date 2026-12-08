'use client';
// Outlet reorder levels: one row per item, two numbers each (reorder at, order quantity), saved together.
import { useActionState, useEffect } from 'react';
import type { FormState } from '@/lib/forms';
import { fmtQty } from '@/lib/units';
import { useT } from '@/lib/i18n/client';
import { SubmitButton, toast } from './client';
import { Alert, inputClass } from './ui';

export type LevelRow = { id: string; name: string; sku: string; unit: string; stock: number; level: number; qty: number | null };

export function ReorderLevelsForm({ action, outletId, rows }: {
  action: (s: FormState, fd: FormData) => Promise<FormState>; outletId: string; rows: LevelRow[];
}) {
  const [state, formAction] = useActionState(action, undefined);
  const t = useT();
  useEffect(() => { if (state?.error) toast.error(state.error); else if (state?.ok) toast.success(state.ok); }, [state]);
  const v = (k: string, d: number | null) => state?.values?.[k] ?? (d ? String(d) : '');
  return (
    <form action={formAction} className="space-y-4">
      <input type="hidden" name="outletId" value={outletId} />
      {state?.error && <Alert title={t('purchasing.f.notSaved')}>{state.error}</Alert>}
      <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-white shadow-card">
        {rows.map((r) => (
          <li key={r.id} data-testid="reorder-row" className="flex flex-wrap items-end gap-3 px-4 py-3">
            <div className="min-w-[10rem] flex-1">
              <p className="font-semibold text-brand-800 [overflow-wrap:anywhere]">{r.name}</p>
              <p className="text-sm text-muted">{r.sku} · {t('purchasing.inStockN', { qty: `${fmtQty(r.stock)} ${r.unit}` })}</p>
            </div>
            <div className="grid w-full grid-cols-2 gap-3 sm:w-72">
            <label className="min-w-0">
              <span className="mb-1 block text-sm font-semibold">{t('purchasing.reorderAt', { unit: r.unit })}</span>
              <input name={`l:${r.id}`} type="number" inputMode="decimal" min={0} step="any" placeholder="0" defaultValue={v(`l:${r.id}`, r.level)} className={inputClass()} />
            </label>
            <label className="min-w-0">
              <span className="mb-1 block text-sm font-semibold">{t('purchasing.orderQty', { unit: r.unit })}</span>
              <input name={`q:${r.id}`} type="number" inputMode="decimal" min={0} step="any" placeholder={t('purchasing.auto')} defaultValue={v(`q:${r.id}`, r.qty)} className={inputClass()} />
            </label>
            </div>
          </li>
        ))}
      </ul>
      <div className="form-actions"><SubmitButton full>{t('purchasing.saveReorder')}</SubmitButton></div>
    </form>
  );
}
