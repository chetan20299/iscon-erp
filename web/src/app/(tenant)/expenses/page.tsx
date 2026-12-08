import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { addRecurringAction, saveCategoryAction, saveExpenseSettingsAction, setBudgetAction, stopRecurringAction } from '@/app/actions/expenses';
import { ActionForm } from '@/components/action-form';
import { ConfirmButton, RenameForm } from '@/components/expense-forms';
import { Pagination, ResponsiveList } from '@/components/list';
import { PostedToast } from '@/components/stock-forms';
import { Badge, Card, LinkButton, PageHeader, SectionTitle, StatTile, cx, fmtDate, inr, inr2 } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { EXPENSE_METHODS, EXPENSE_STATUS, budgetRows, canManageCategories, expenseLocations, expenseScope, expenseSettings } from '@/lib/expenses';
import { opts } from '@/lib/labels';
import { paging, totalOf } from '@/lib/paging';
import { can } from '@/lib/permissions';
import { getT } from '@/lib/i18n/server';
import { istToday } from '@/lib/sales';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('finance.exp.title') };
}

const PLACE = `coalesce(o.name, w.name, 'Head office')`;

export default async function ExpensesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const ctx = await requireTenant(undefined, 'expenses');
  const p = ctx.permissions;
  const approver = can(p, 'expenses.approve');
  if (!approver && !can(p, 'expenses.record')) redirect('/no-access');
  const sp = await searchParams;
  const t = await getT();
  const catAdmin = canManageCategories(ctx);
  const TABS: [string, string][] = [['all', t('common.all')], ['approve', t('finance.exp.tab.approve')], ['recurring', t('finance.exp.tab.recurring')], ['budgets', t('finance.exp.tab.budgets')], ...(catAdmin ? [['categories', t('finance.exp.tab.categories')] as [string, string]] : [])];
  const tab = TABS.some((x) => x[0] === sp.tab) ? sp.tab! : 'all';
  const month = sp.month && /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month) ? sp.month : istToday().slice(0, 7);
  const pg = paging(sp);
  const d = await withTenant(ctx, async (tx) => {
    const scope = expenseScope(tx, ctx);
    const [s] = await tx<{ month: string; pending: number; pending_amt: string }[]>`
      SELECT coalesce(sum(e.amount) FILTER (WHERE e.status = 'approved' AND e.expense_date >= date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata'))::date), 0) AS month,
             count(*) FILTER (WHERE e.status = 'pending')::int AS pending,
             coalesce(sum(e.amount) FILTER (WHERE e.status = 'pending'), 0) AS pending_amt
      FROM expenses e WHERE ${scope}`;
    const budgets = await budgetRows(tx, ctx, tab === 'budgets' ? month : istToday().slice(0, 7));
    const rows = tab === 'all' || tab === 'approve' ? await tx`
      SELECT count(*) OVER() AS total_count, e.id, e.number, e.expense_date, e.amount, e.paid_to, e.status, e.created_by, c.name AS category, ${tx.unsafe(PLACE)} AS place
      FROM expenses e JOIN expense_categories c ON c.id = e.category_id LEFT JOIN outlets o ON o.id = e.outlet_id LEFT JOIN warehouses w ON w.id = e.warehouse_id
      WHERE ${scope} AND (${tab}::text = 'all' OR e.status = 'pending')
      ORDER BY (e.status = 'pending') DESC, e.expense_date DESC, e.created_at DESC LIMIT ${pg.limit} OFFSET ${pg.offset}` : [];
    const recurring = tab === 'recurring' ? await tx`
      SELECT e.id, e.name, e.amount, e.paid_to, e.day_of_month, e.status, e.starts_on, c.name AS category, ${tx.unsafe(PLACE)} AS place,
             (SELECT max(x.period) FROM expenses x WHERE x.recurring_id = e.id) AS last_period
      FROM recurring_expenses e JOIN expense_categories c ON c.id = e.category_id LEFT JOIN outlets o ON o.id = e.outlet_id LEFT JOIN warehouses w ON w.id = e.warehouse_id
      WHERE ${scope} ORDER BY (e.status = 'active') DESC, e.created_at DESC` : [];
    const form = approver && (tab === 'recurring' || tab === 'budgets') ? {
      locations: (await expenseLocations(tx, ctx)).map((l) => ({ value: l.key, label: l.name })),
      categories: (await tx<{ id: string; name: string }[]>`SELECT id, name FROM expense_categories WHERE status = 'active' ORDER BY sort_order, name`).map((c) => ({ value: c.id, label: c.name })),
    } : null;
    const settings = await expenseSettings(tx);
    const cats = tab === 'categories' ? await tx<{ id: string; name: string; status: string; used: number }[]>`
      SELECT c.id, c.name, c.status, (SELECT count(*)::int FROM expenses x WHERE x.category_id = c.id) AS used
      FROM expense_categories c ORDER BY (c.status = 'active') DESC, c.sort_order, c.name` : [];
    return { s, budgets, rows, recurring, form, settings, cats };
  });
  const over = d.budgets.filter((b) => b.over).length;
  const today = istToday();
  const st = (s: string) => <Badge tone={EXPENSE_STATUS[s][1]}>{t.dyn(`finance.exp.status.${s}`, EXPENSE_STATUS[s][0])}</Badge>;
  const onOff = (s: string) => <Badge tone={s === 'active' ? 'green' : 'gray'}>{s === 'active' ? t('common.active') : t('finance.exp.stopped')}</Badge>;
  const budgetBadge = (over: boolean) => <Badge tone={over ? 'red' : 'green'}>{over ? t('finance.exp.overBudget') : t('finance.exp.withinBudget')}</Badge>;
  return (
    <>
      {sp.saved && <PostedToast text={t('common.saved')} />}
      <PageHeader title={t('finance.exp.title')} icon="receipt" subtitle={t('finance.exp.subtitle')}
        action={can(p, 'expenses.record') && <LinkButton href="/expenses/new" variant="accent" icon="plus">{t('finance.exp.add')}</LinkButton>} />
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-3">
        <StatTile label={t('finance.exp.monthApproved')} value={inr(d.s.month)} icon="wallet" href="/expenses" />
        <StatTile label={t('finance.exp.tab.approve')} value={d.s.pending} icon="clock" tone={d.s.pending ? 'saffron' : 'green'} href="/expenses?tab=approve"
          hint={d.s.pending ? t('finance.exp.waiting', { amount: inr(d.s.pending_amt) }) : t('finance.exp.nothingWaiting')} />
        <StatTile label={t('finance.exp.overBudget')} value={over} icon="alert" tone={over ? 'red' : 'green'} href="/expenses?tab=budgets"
          hint={d.budgets.length ? (d.budgets.length === 1 ? t('finance.exp.ofBudgetsOne') : t('finance.exp.ofBudgets', { count: d.budgets.length })) : t('finance.exp.noBudgetSet')} />
      </div>
      <nav aria-label={t('finance.exp.views')} className="scroll-x -mx-4 mb-4 px-4">
        <ul className="flex gap-2">
          {TABS.map(([k, label]) => (
            <li key={k}><Link href={`/expenses?tab=${k}`} aria-current={tab === k ? 'page' : undefined}
              className={cx('inline-flex min-h-11 items-center whitespace-nowrap rounded-full px-4 text-sm font-semibold transition active:scale-95',
                tab === k ? 'bg-brand-700 text-white shadow-card' : 'border border-line bg-white text-brand-800 hover:border-brand-300')}>{label}</Link></li>
          ))}
        </ul>
      </nav>

      {(tab === 'all' || tab === 'approve') && (
        <>
          <ResponsiveList rows={d.rows} href={(r) => `/expenses/${r.id}`} emptyIcon="receipt"
            empty={tab === 'approve' ? t('finance.exp.emptyApprove') : t('finance.exp.emptyAll')}
            mobileRow={(r) => ({ title: `${r.category} · ${r.place}`, sub: `${r.number} · ${r.paid_to} · ${fmtDate(r.expense_date, t.locale)}`, value: inr(r.amount),
              badge: st(r.status) })}
            columns={[
              { label: t('finance.exp.col.expense'), primary: true, cell: (r) => r.number },
              { label: t('common.date'), cell: (r) => fmtDate(r.expense_date, t.locale) },
              { label: t('finance.exp.col.place'), cell: (r) => r.place },
              { label: t('finance.exp.col.category'), cell: (r) => r.category },
              { label: t('finance.exp.col.paidTo'), cell: (r) => r.paid_to },
              { label: t('common.amount'), align: 'right', cell: (r) => inr2(r.amount) },
              { label: t('common.status'), badge: true, cell: (r) => st(r.status) },
            ]} />
          <Pagination path="/expenses" params={{ tab }} page={pg.page} size={pg.size} total={totalOf(d.rows)} shown={d.rows.length} />
        </>
      )}

      {tab === 'recurring' && (
        <div className="space-y-4">
          <p className="text-sm text-muted">{t('finance.exp.recurringIntro')}</p>
          <ResponsiveList rows={d.recurring} emptyIcon="calendar" empty={t('finance.exp.emptyRecurring')}
            mobileRow={(r) => ({ title: `${r.name} · ${r.place}`, sub: t('finance.exp.recurringSub', { category: r.category, day: String(r.day_of_month), paidTo: r.paid_to }), value: inr(r.amount),
              badge: onOff(r.status) })}
            columns={[
              { label: t('common.name'), primary: true, cell: (r) => r.name },
              { label: t('finance.exp.col.place'), cell: (r) => r.place },
              { label: t('finance.exp.col.category'), cell: (r) => r.category },
              { label: t('finance.exp.col.paidTo'), cell: (r) => r.paid_to },
              { label: t('finance.exp.col.day'), align: 'right', cell: (r) => r.day_of_month },
              { label: t('common.amount'), align: 'right', cell: (r) => inr2(r.amount) },
              { label: t('finance.exp.col.lastMade'), cell: (r) => r.last_period ?? '—' },
              { label: t('common.status'), badge: true, cell: (r) => onOff(r.status) },
              ...(approver ? [{ label: '', cell: (r: (typeof d.recurring)[number]) => r.status === 'active'
                ? <ConfirmButton action={stopRecurringAction} hidden={{ id: r.id }} label={t('finance.exp.stop')} confirm={t('finance.exp.stopConfirm', { name: r.name })} /> : null }] : []),
            ]} />
          {d.form && (
            <ActionForm action={addRecurringAction} submitLabel={t('finance.exp.addMonthly')} values={{ day: '1', startsOn: today, method: 'bank_transfer' }} sections={[{
              title: t('finance.exp.newMonthly'), description: t('finance.exp.newMonthlyDesc'), fields: [
                { name: 'name', label: t('common.name'), required: true, placeholder: t('finance.exp.rentPlaceholder') },
                { name: 'location', label: t('finance.exp.col.place'), type: 'select', required: true, options: d.form.locations },
                { name: 'categoryId', label: t('finance.exp.col.category'), type: 'select', required: true, options: d.form.categories },
                { name: 'paidTo', label: t('finance.exp.col.paidTo'), required: true },
                { name: 'amount', label: t('finance.exp.amountRs'), type: 'number', inputMode: 'decimal', step: '0.01', min: 0, required: true },
                { name: 'gst', label: t('finance.exp.gstInsideRs'), type: 'number', inputMode: 'decimal', step: '0.01', min: 0 },
                { name: 'method', label: t('finance.exp.paidBy'), type: 'select', options: opts(EXPENSE_METHODS, t, 'orders.method') },
                { name: 'day', label: t('finance.exp.dayOfMonth'), type: 'number', inputMode: 'numeric', min: 1, required: true },
                { name: 'startsOn', label: t('finance.exp.startsFrom'), type: 'date', required: true },
              ] }]} />
          )}
        </div>
      )}

      {tab === 'budgets' && (
        <div className="space-y-4">
          <form className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="tab" value="budgets" />
            <label className="text-sm font-semibold">{t('finance.exp.month')}<input type="month" name="month" defaultValue={month} className="mt-1 block min-h-12 rounded-full border border-stone-300 bg-white px-4" /></label>
            <button className="min-h-12 rounded-full bg-brand-700 px-6 font-semibold text-white">{t('finance.exp.show')}</button>
          </form>
          <ResponsiveList rows={d.budgets.map((b) => ({ ...b, left: b.amount - b.spent }))} emptyIcon="chart" empty={t('finance.exp.emptyBudget')}
            mobileRow={(r) => ({ title: `${r.category} · ${r.place}`, sub: t('finance.exp.budgetSub', { budget: inr(r.amount), spent: inr(r.spent) }), value: inr(r.left),
              badge: budgetBadge(r.over) })}
            columns={[
              { label: t('finance.exp.col.category'), primary: true, cell: (r) => r.category },
              { label: t('finance.exp.col.place'), cell: (r) => r.place },
              { label: t('finance.exp.col.budget'), align: 'right', cell: (r) => inr2(r.amount) },
              { label: t('finance.exp.col.spent'), align: 'right', cell: (r) => inr2(r.spent) },
              { label: t('finance.exp.col.left'), align: 'right', cell: (r) => <span className={cx('font-semibold', r.over ? 'text-red-700' : 'text-emerald-700')}>{inr2(r.left)}</span> },
              { label: t('common.status'), badge: true, cell: (r) => budgetBadge(r.over) },
            ]} />
          <p className="text-sm text-muted">{t('finance.exp.spentNote')}</p>
          {d.form && (
            <ActionForm action={setBudgetAction} submitLabel={t('finance.exp.saveBudget')} hidden={{ period: month }} sections={[{
              title: t('finance.exp.setBudget', { month }), description: t('finance.exp.setBudgetDesc'), fields: [
                { name: 'location', label: t('finance.exp.col.place'), type: 'select', required: true, options: d.form.locations },
                { name: 'categoryId', label: t('finance.exp.col.category'), type: 'select', required: true, options: d.form.categories },
                { name: 'amount', label: t('finance.exp.budgetRs'), type: 'number', inputMode: 'decimal', step: '0.01', min: 0, required: true },
              ] }]} />
          )}
          {can(p, 'settings.manage') && (
            <ActionForm action={saveExpenseSettingsAction} submitLabel={t('finance.exp.saveLimit')} values={{ autoApproveBelow: String(d.settings.autoApproveBelow) }} sections={[{
              title: t('finance.exp.approvalLimit'), description: t('finance.exp.approvalLimitDesc'), fields: [
                { name: 'autoApproveBelow', label: t('finance.exp.autoBelow'), type: 'number', inputMode: 'decimal', step: '1', min: 0 },
              ] }]} />
          )}
          {!approver && <Card><SectionTitle>{t('finance.exp.tab.budgets')}</SectionTitle><p className="text-sm text-muted">{t('finance.exp.hoSetsBudgets')}</p></Card>}
        </div>
      )}

      {tab === 'categories' && (
        <div className="space-y-4">
          <p className="text-sm text-muted">{t('finance.exp.catIntro')}</p>
          <ul className="divide-y divide-line rounded-2xl border border-line bg-white shadow-card">
            {d.cats.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-3 p-3 sm:p-4">
                <RenameForm action={saveCategoryAction} id={c.id} name={c.name} />
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={c.status === 'active' ? 'green' : 'gray'}>{c.status === 'active' ? t('common.on') : t('common.off')}</Badge>
                  <span className="text-sm text-muted">{c.used === 1 ? t('finance.exp.countOne') : t('finance.exp.count', { count: c.used })}</span>
                  <ConfirmButton action={saveCategoryAction} hidden={{ id: c.id, status: c.status === 'active' ? 'archived' : 'active' }}
                    label={c.status === 'active' ? t('finance.exp.turnOff') : t('finance.exp.turnOn')}
                    confirm={c.status === 'active' ? t('finance.exp.turnOffConfirm', { name: c.name }) : t('finance.exp.turnOnConfirm', { name: c.name })} />
                </div>
              </li>
            ))}
          </ul>
          <ActionForm action={saveCategoryAction} submitLabel={t('finance.exp.addCategory')} sections={[{
            title: t('finance.exp.newCategory'), description: t('finance.exp.newCategoryDesc'), fields: [
              { name: 'name', label: t('finance.exp.categoryName'), required: true, placeholder: t('finance.exp.categoryPlaceholder') },
            ] }]} />
        </div>
      )}
    </>
  );
}
