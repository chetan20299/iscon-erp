import type { Metadata } from 'next';
import { ResponsiveList } from '@/components/list';
import { Badge, BackLink, Card, PageHeader, SectionTitle, StatTile, cx, inr, inr2 } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { computePnl, isHeadOffice } from '@/lib/expenses';
import { getT } from '@/lib/i18n/server';
import { istToday } from '@/lib/sales';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('finance.pnl.title') };
}

const isDate = (v?: string) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
const pct = (n: number, of: number) => (of ? `${(n / of * 100).toFixed(1)}%` : '—');

/** this month / last month / custom → IST date range. */
function range(sp: { period?: string; from?: string; to?: string }) {
  const today = istToday();
  const first = `${today.slice(0, 8)}01`;
  if (sp.period === 'last') {
    const d = new Date(`${first}T00:00:00Z`); d.setUTCDate(0); // last day of last month
    const to = d.toISOString().slice(0, 10);
    return { period: 'last', from: `${to.slice(0, 8)}01`, to };
  }
  if (sp.period === 'custom' && isDate(sp.from) && isDate(sp.to) && sp.from! <= sp.to!) return { period: 'custom', from: sp.from!, to: sp.to! };
  return { period: 'this', from: first, to: today };
}

// Head Office only by default (reports.pnl is not given to franchise roles). If a business grants it to a franchise
// role, that person sees only their own outlets: no warehouses, no head office, no franchise invoice income.
export default async function PnlPage({ searchParams }: { searchParams: Promise<{ period?: string; from?: string; to?: string; location?: string }> }) {
  const ctx = await requireTenant('reports.pnl', 'reports_advanced');
  const sp = await searchParams;
  const r = range(sp);
  const d = await withTenant(ctx, (tx) => computePnl(tx, ctx, { from: r.from, to: r.to, location: sp.location }));
  const t = d.totals;
  const tr = await getT();
  const office = isHeadOffice(ctx);
  const chosen = d.locations.find((l) => l.key === sp.location);
  const field = 'mt-1 block min-h-12 rounded-full border border-stone-300 bg-white px-4';
  const line = (label: string, v: number, o: { bold?: boolean; sub?: boolean; neg?: boolean; muted?: boolean; share?: boolean } = {}) => (
    <tr key={label} className={cx('border-b border-line last:border-0', o.bold && 'font-bold text-brand-800')}>
      <td className={cx('py-2 pr-3', o.sub && 'pl-4', o.muted && 'italic text-muted')}>{label}</td>
      <td className={cx('whitespace-nowrap py-2 text-right tabular-nums', o.muted && 'italic text-muted', o.bold && v < 0 && 'text-red-700')}>{o.neg && v ? `− ${inr2(v)}` : inr2(v)}</td>
      <td className="whitespace-nowrap py-2 pl-3 text-right text-sm text-muted tabular-nums">{o.share ? pct(v, t.income) : ''}</td>
    </tr>
  );
  return (
    <>
      <PageHeader back={<BackLink href="/reports">{tr('finance.rep.title')}</BackLink>} title={tr('finance.pnl.title')} icon="chart"
        subtitle={tr('finance.pnl.subtitle', { place: chosen?.name ?? (office ? tr('finance.pnl.wholeBusiness') : tr('finance.pnl.myOutlets')), from: r.from, to: r.to })} />
      <form className="mb-4 flex flex-wrap items-end gap-2">
        <label className="text-sm font-semibold">{tr('finance.pnl.period')}
          <select name="period" defaultValue={r.period} className={field}>
            <option value="this">{tr('finance.pnl.thisMonth')}</option><option value="last">{tr('finance.pnl.lastMonth')}</option><option value="custom">{tr('finance.pnl.custom')}</option>
          </select></label>
        <label className="text-sm font-semibold">{tr('finance.rep.from')}<input type="date" name="from" defaultValue={r.from} className={field} /></label>
        <label className="text-sm font-semibold">{tr('finance.rep.to')}<input type="date" name="to" defaultValue={r.to} className={field} /></label>
        <label className="min-w-0 text-sm font-semibold">{tr('finance.pnl.place')}
          <select name="location" defaultValue={chosen?.key ?? ''} className={cx(field, 'max-w-full')}>
            <option value="">{office ? tr('finance.pnl.allPlaces') : tr('finance.pnl.allMyOutlets')}</option>
            {d.locations.map((l) => <option key={l.key} value={l.key}>{l.type === 'warehouse' ? tr('finance.pnl.warehouseOf', { name: l.name }) : l.name}</option>)}
          </select></label>
        <button className="min-h-12 rounded-full bg-brand-700 px-6 font-semibold text-white">{tr('finance.rep.show')}</button>
      </form>
      <p className="-mt-2 mb-4 text-sm text-muted">{tr('finance.pnl.customNote')}</p>
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={tr('finance.pnl.income')} value={inr(t.income)} icon="wallet" />
        <StatTile label={tr('finance.pnl.materialWastage')} value={inr(t.materialCost + t.wastage)} icon="box" hint={tr('finance.pnl.ofIncome', { pct: pct(t.materialCost + t.wastage, t.income) })} />
        <StatTile label={tr('finance.pnl.expenses')} value={inr(t.expenseTotal)} icon="receipt" hint={tr('finance.pnl.ofIncome', { pct: pct(t.expenseTotal, t.income) })} />
        <StatTile label={tr('finance.pnl.netProfit')} value={inr(t.net)} icon="chart" tone={t.net < 0 ? 'red' : 'green'} hint={tr('finance.pnl.margin', { pct: pct(t.net, t.income) })} />
      </div>
      <Card className="mb-6">
        <SectionTitle>{tr('finance.pnl.statement')}</SectionTitle>
        <div className="scroll-x">
          <table className="w-full min-w-[20rem] text-left">
            <tbody>
              {line(tr('finance.pnl.outletSales'), t.sales, { sub: true })}
              {office && line(tr('finance.pnl.franchiseIncome'), t.franchiseIncome, { sub: true })}
              {line(tr('finance.pnl.totalIncome'), t.income, { bold: true })}
              {line(t.byRecipe ? (t.byRecipe === 1 ? tr('finance.pnl.materialRecipeOne') : tr('finance.pnl.materialRecipe', { count: t.byRecipe })) : tr('finance.pnl.material'),
                t.materialCost - t.dispatchCost, { sub: true, neg: true, share: true })}
              {office && line(tr('finance.pnl.dispatch'), t.dispatchCost, { sub: true, neg: true, share: true })}
              {line(tr('finance.pnl.recipeCompare'), t.recipeCost, { sub: true, muted: true })}
              {line(tr('finance.pnl.wastage'), t.wastage, { sub: true, neg: true, share: true })}
              {line(tr('finance.pnl.grossMargin'), t.gross, { bold: true, share: true })}
              {d.categories.map((c) => line(c, t.expenses[c], { sub: true, neg: true, share: true }))}
              {line(tr('finance.pnl.totalExpenses'), t.expenseTotal, { bold: true, share: true })}
              {line(tr('finance.pnl.netProfit'), t.net, { bold: true, share: true })}
            </tbody>
          </table>
        </div>
      </Card>
      <SectionTitle>{tr('finance.pnl.byPlace')}</SectionTitle>
      <ResponsiveList rows={d.rows.map((x) => ({ ...x, id: x.key }))} emptyIcon="chart" empty={tr('finance.pnl.noPlaces')}
        mobileRow={(x) => ({ title: x.name, sub: tr('finance.pnl.rowSub', { income: inr(x.income), material: inr(x.materialCost + x.wastage), expenses: inr(x.expenseTotal) }),
          value: <span className={x.net < 0 ? 'text-red-700' : 'text-emerald-700'}>{inr(x.net)}</span>,
          badge: x.byRecipe ? <Badge tone="amber">{tr('finance.pnl.byRecipe')}</Badge> : undefined })}
        columns={[
          { label: tr('finance.pnl.place'), primary: true, cell: (x) => x.type === 'warehouse' ? tr('finance.pnl.warehouseOf', { name: x.name }) : x.name },
          { label: tr('finance.pnl.income'), align: 'right', cell: (x) => inr(x.income) },
          { label: tr('finance.pnl.col.material'), align: 'right', cell: (x) => <>{inr(x.materialCost)}{x.byRecipe && <span className="block text-xs text-saffron-700">{tr('finance.pnl.byRecipeLower')}</span>}</> },
          { label: tr('finance.pnl.wastage'), align: 'right', cell: (x) => inr(x.wastage) },
          { label: tr('finance.pnl.col.gross'), align: 'right', cell: (x) => inr(x.gross) },
          { label: tr('finance.pnl.expenses'), align: 'right', cell: (x) => inr(x.expenseTotal) },
          { label: tr('finance.pnl.netProfit'), align: 'right', cell: (x) => <strong className={x.net < 0 ? 'text-red-700' : 'text-emerald-700'}>{inr(x.net)}</strong> },
          { label: tr('finance.pnl.col.margin'), align: 'right', cell: (x) => pct(x.net, x.income) },
        ]} />
      <Card className="mt-4"><p className="text-sm text-muted">{tr('finance.pnl.note')}</p></Card>
    </>
  );
}
