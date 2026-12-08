import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { ResponsiveList, Tabs } from '@/components/list';
import { Badge, Card, PageHeader, StatTile, cx, inr, inr2 } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n/server';
import { can } from '@/lib/permissions';
import { istToday, salesTabs } from '@/lib/sales';
import { outletScope } from '@/lib/scope';
import { requireTenant } from '@/lib/session';
import { fmtQty } from '@/lib/units';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('sales.tab.consumption') };
}

// Theoretical = what posted sales should have used by their recipes.
// Actual = stock used/issued + stock count and adjustment differences at the outlet (reversals follow the entry they undo).
// Wastage is shown on its own: it is recorded loss, not unexplained use.
export default async function ConsumptionPage({ searchParams }: { searchParams: Promise<{ outlet?: string; from?: string; to?: string }> }) {
  const ctx = await requireTenant(undefined, 'recipes');
  if (!can(ctx.permissions, 'recipes.manage') && !can(ctx.permissions, 'inventory.view')) redirect('/no-access');
  const t = await getT();
  const sp = await searchParams;
  const today = istToday();
  const isDate = (v?: string) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const from = isDate(sp.from) ? sp.from! : `${today.slice(0, 8)}01`;
  const to = isDate(sp.to) ? sp.to! : today;
  const d = await withTenant(ctx, async (tx) => {
    const outlets = await tx<{ id: string; name: string }[]>`SELECT o.id, o.name FROM outlets o WHERE o.status <> 'closed' AND ${outletScope(tx, ctx)} ORDER BY o.name`;
    const ids = sp.outlet && outlets.some((o) => o.id === sp.outlet) ? [sp.outlet] : outlets.map((o) => o.id);
    const rows = await tx<{ id: string; name: string; unit: string; theory: string; theory_value: string; actual: string; actual_value: string; wastage: string }[]>`
      WITH t AS (
        SELECT c.product_id, sum(c.qty) AS qty, sum(c.qty * c.unit_cost) AS value
        FROM sales_consumption c JOIN sales_entries e ON e.id = c.entry_id
        WHERE e.status = 'posted' AND e.outlet_id = ANY(${ids}::uuid[]) AND e.business_date BETWEEN ${from} AND ${to}
        GROUP BY c.product_id),
      a AS (
        SELECT l.product_id,
               -sum(l.qty) FILTER (WHERE coalesce(o.movement_type, m.movement_type) IN ('issue','count','adjustment')) AS qty,
               -sum(l.value) FILTER (WHERE coalesce(o.movement_type, m.movement_type) IN ('issue','count','adjustment')) AS value,
               -sum(l.qty) FILTER (WHERE coalesce(o.movement_type, m.movement_type) = 'wastage') AS wastage
        FROM stock_ledger l JOIN stock_movements m ON m.id = l.movement_id LEFT JOIN stock_movements o ON o.id = m.reverses_movement_id
        WHERE l.location_type = 'outlet' AND l.location_id = ANY(${ids}::uuid[])
          AND (l.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN ${from} AND ${to}
        GROUP BY l.product_id)
      SELECT p.id, p.name, u.code AS unit, coalesce(t.qty, 0) AS theory, coalesce(t.value, 0) AS theory_value,
             coalesce(a.qty, 0) AS actual, coalesce(a.value, 0) AS actual_value, coalesce(a.wastage, 0) AS wastage
      FROM products p JOIN units u ON u.id = p.stock_unit_id LEFT JOIN t ON t.product_id = p.id LEFT JOIN a ON a.product_id = p.id
      WHERE coalesce(t.qty, 0) <> 0 OR coalesce(a.qty, 0) <> 0 OR coalesce(a.wastage, 0) <> 0
      ORDER BY p.name`;
    const [s] = await tx`SELECT coalesce(sum(net - tax), 0) AS sales, count(*)::int AS entries FROM sales_entries
                         WHERE status = 'posted' AND outlet_id = ANY(${ids}::uuid[]) AND business_date BETWEEN ${from} AND ${to}`;
    return { outlets, rows, s };
  });
  const rows = d.rows.map((r) => {
    const theory = Number(r.theory), actual = Number(r.actual);
    const diff = actual - theory;
    const pct = theory > 0 ? diff / theory * 100 : null;
    // Value the gap at the actual average cost when known, else at the recipe cost.
    const unitCost = actual ? Number(r.actual_value) / actual : theory ? Number(r.theory_value) / theory : 0;
    return { ...r, theory, actual, diff, pct, gapValue: diff * unitCost, wastage: Number(r.wastage) };
  });
  const theoryValue = rows.reduce((a, r) => a + Number(r.theory_value), 0);
  const actualValue = rows.reduce((a, r) => a + Number(r.actual_value), 0);
  const over = rows.filter((r) => r.pct != null && r.pct > 5);
  const tone = (p: number | null) => (p == null ? 'gray' : p > 10 ? 'red' : p > 5 ? 'amber' : p < -10 ? 'blue' : 'green');
  const word = (r: (typeof rows)[number]) => r.theory === 0 ? t('sales.usedNoSale') : r.actual === 0 ? t('sales.noUseRecorded') : `${r.pct! > 0 ? '+' : ''}${r.pct!.toFixed(1)}%`;
  const tabs = salesTabs(ctx.permissions, ctx.subscription?.features, t);
  const pctOf = (v: number) => (Number(d.s.sales) ? t('sales.pctOfSales', { pct: (v / Number(d.s.sales) * 100).toFixed(0) }) : undefined);
  return (
    <>
      <PageHeader title={t('sales.tab.consumption')} icon="chart" subtitle={t('sales.usedSubtitle')} />
      {tabs.length > 1 && <Tabs tabs={tabs} active="/sales/consumption" />}
      <form className="mb-4 flex flex-wrap items-end gap-2">
        <label className="min-w-0 max-w-full text-sm font-semibold">{t('sales.col.outlet')}
          <select name="outlet" defaultValue={sp.outlet ?? ''} className="mt-1 block min-h-12 max-w-full rounded-full border border-stone-300 bg-white px-4">
            <option value="">{t('sales.allMyOutlets')}</option>{d.outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select></label>
        <label className="text-sm font-semibold">{t('sales.from')}<input type="date" name="from" defaultValue={from} max={today} className="mt-1 block min-h-12 rounded-full border border-stone-300 bg-white px-4" /></label>
        <label className="text-sm font-semibold">{t('sales.to')}<input type="date" name="to" defaultValue={to} max={today} className="mt-1 block min-h-12 rounded-full border border-stone-300 bg-white px-4" /></label>
        <button className="min-h-12 rounded-full bg-brand-700 px-6 font-semibold text-white">{t('sales.show')}</button>
      </form>
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t('sales.salesBeforeGst')} value={inr(d.s.sales)} icon="wallet" hint={t('sales.entries', { count: d.s.entries })} />
        <StatTile label={t('sales.shouldHaveUsed')} value={inr(theoryValue)} icon="chef" hint={pctOf(theoryValue)} />
        <StatTile label={t('sales.actuallyUsed')} value={inr(actualValue)} icon="box" hint={pctOf(actualValue)} />
        <StatTile label={t('sales.usedTooMuch')} value={over.length} hint={t('sales.over5')} icon="alert" tone={over.length ? 'red' : 'green'} />
      </div>
      <ResponsiveList rows={rows} emptyIcon="chart" empty={t('sales.noUse')}
        mobileRow={(r) => ({ title: r.name, sub: `${t('sales.mobileUse', { should: fmtQty(r.theory), used: fmtQty(r.actual), unit: r.unit })}${r.wastage ? ` · ${t('sales.wasted', { qty: fmtQty(r.wastage) })}` : ''}`,
          value: <span className={cx(r.gapValue > 0 ? 'text-red-700' : 'text-emerald-700')}>{inr2(r.gapValue)}</span>, badge: <Badge tone={tone(r.pct)}>{word(r)}</Badge> })}
        columns={[
          { label: t('sales.col.material'), primary: true, cell: (r) => r.name },
          { label: t('sales.shouldHaveUsed'), align: 'right', cell: (r) => `${fmtQty(r.theory)} ${r.unit}` },
          { label: t('sales.actuallyUsed'), align: 'right', cell: (r) => `${fmtQty(r.actual)} ${r.unit}` },
          { label: t('sales.col.difference'), align: 'right', cell: (r) => <span className={cx('font-semibold', r.diff > 0 ? 'text-red-700' : 'text-emerald-700')}>{r.diff > 0 ? '+' : ''}{fmtQty(r.diff)}</span> },
          { label: t('sales.col.value'), align: 'right', cell: (r) => inr2(r.gapValue) },
          { label: t('sales.col.wastage'), align: 'right', cell: (r) => r.wastage ? `${fmtQty(r.wastage)} ${r.unit}` : '—' },
          { label: t('common.status'), badge: true, cell: (r) => <Badge tone={tone(r.pct)}>{word(r)}</Badge> },
        ]} />
      <Card className="mt-4"><p className="text-sm text-muted">{t('sales.usedNote')}</p></Card>
    </>
  );
}
