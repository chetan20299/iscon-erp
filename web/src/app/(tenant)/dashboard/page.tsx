import type { Metadata } from 'next';
import Link from 'next/link';
import { SampleBlock } from '@/components/demo';
import { Icon, type IconName } from '@/components/icon';
import { Alert, Card, SectionTitle, StatTile, cx, fmtDate, fmtDateTime, inr } from '@/components/ui';
import type { Tx } from '@/lib/db';
import { describeAudit } from '@/lib/audit-labels';
import { withTenant } from '@/lib/db';
import { DEMO_MODE, samplePreview } from '@/lib/demo';
import { expenseSummary } from '@/lib/expenses';
import { MOVEMENT_LABELS, TONE_BG, TYPE_ICON, TYPE_TONE, inLocations, myLocations } from '@/lib/inventory';
import { CURRENT_PHASE } from '@/lib/nav';
import { can, type Permission } from '@/lib/permissions';
import { hasFeature } from '@/lib/plans';
import { outletScope, warehouseScope } from '@/lib/scope';
import { requireTenant, type TenantContext } from '@/lib/session';
import type { Key, T } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('dash.title') };
}

type Action = { label: Key; href: string; icon: IconName; phase: number; permission: Permission; tone: string };
const ACTIONS: Action[] = [
  { label: 'dash.act.stockIn', href: '/stock/in', icon: 'stockIn', phase: 3, permission: 'inventory.move', tone: 'bg-emerald-600' },
  { label: 'dash.act.checkStock', href: '/stock', icon: 'box', phase: 3, permission: 'inventory.view', tone: 'bg-brand-600' },
  { label: 'dash.act.wastage', href: '/stock/out?kind=wastage', icon: 'trash', phase: 3, permission: 'inventory.wastage', tone: 'bg-red-600' },
  { label: 'dash.act.stockCount', href: '/stock/count', icon: 'count', phase: 3, permission: 'inventory.count', tone: 'bg-saffron-600' },
  { label: 'dash.act.transfer', href: '/stock/transfer', icon: 'transfer', phase: 3, permission: 'inventory.move', tone: 'bg-sky-600' },
  { label: 'dash.act.placeOrder', href: '/orders/new', icon: 'cart', phase: 5, permission: 'orders.place', tone: 'bg-saffron-600' },
  { label: 'dash.act.receive', href: '/orders?tab=receive', icon: 'truck', phase: 5, permission: 'orders.receive', tone: 'bg-emerald-600' },
  { label: 'dash.act.payDues', href: '/dues/payments/new', icon: 'wallet', phase: 5, permission: 'orders.place', tone: 'bg-violet-600' },
  { label: 'dash.act.recordSales', href: '/sales/new', icon: 'chef', phase: 6, permission: 'sales.record', tone: 'bg-rose-600' },
  { label: 'dash.act.recordPayment', href: '/payments/new', icon: 'wallet', phase: 4, permission: 'payments.record', tone: 'bg-violet-600' },
  { label: 'dash.act.addExpense', href: '/expenses/new', icon: 'receipt', phase: 7, permission: 'expenses.record', tone: 'bg-amber-600' },
  { label: 'dash.act.addStaff', href: '/users/new', icon: 'users', phase: 1, permission: 'users.manage', tone: 'bg-stone-700' },
];

function QuickActions({ ctx, t, hidePending = false }: { ctx: TenantContext; t: T; hidePending?: boolean }) {
  // Head Office records outlet payments itself (Record Payment); "Pay Dues" is the franchisee's button.
  const mine = ACTIONS.filter((a) => can(ctx.permissions, a.permission) && (!hidePending || a.phase <= CURRENT_PHASE)
    && !(a.href === '/dues/payments/new' && can(ctx.permissions, 'payments.record')));
  if (!mine.length) return null;
  return (
    <div className="grid grid-cols-2 gap-3 min-[480px]:grid-cols-3 lg:grid-cols-5">
      {mine.map((a) => a.phase <= CURRENT_PHASE ? (
        <Link key={a.label} href={a.href}
          className="group flex min-h-28 flex-col items-center justify-center gap-2.5 rounded-2xl border border-line bg-white p-3 text-center font-semibold text-brand-800 shadow-card transition hover:-translate-y-0.5 hover:shadow-lift active:scale-95">
          <span className={cx('flex h-12 w-12 items-center justify-center rounded-2xl text-white shadow-card transition group-hover:scale-105', a.tone)}><Icon name={a.icon} className="h-6 w-6" /></span>
          <span className="min-w-0 [overflow-wrap:anywhere]">{t(a.label)}</span>
        </Link>
      ) : (
        <div key={a.label} aria-disabled="true" className="flex min-h-28 flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed border-stone-300 bg-white/50 p-3 text-center font-semibold text-stone-400">
          <Icon name={a.icon} className="h-7 w-7" /> {t(a.label)}
          <span className="text-xs font-normal">{t('common.phase', { phase: a.phase })}</span>
        </div>
      ))}
    </div>
  );
}

function Hero({ ctx, t, title, children }: { ctx: TenantContext; t: T; title?: string; children?: React.ReactNode }) {
  const hour = Number(new Intl.DateTimeFormat('en-IN', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' }).format(new Date()));
  const part = t(hour < 12 ? 'dash.goodMorning' : hour < 17 ? 'dash.goodAfternoon' : 'dash.goodEvening');
  const namaste = t('dash.namaste', { name: ctx.user.fullName.split(' ')[0] });
  return (
    <section className="relative mb-6 animate-fade-up overflow-hidden rounded-3xl bg-brand-800 p-5 text-white shadow-lift sm:p-6">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[radial-gradient(60%_80%_at_100%_0%,rgba(242,149,27,.35),transparent_60%),radial-gradient(50%_70%_at_0%_100%,rgba(155,211,180,.18),transparent_70%)]" />
      <div className="relative">
        <p className="text-sm font-semibold text-mint">{part} · {fmtDate(new Date(), t.locale)}</p>
        <h1 className="mt-1 font-display text-2xl font-extrabold [overflow-wrap:anywhere] sm:text-3xl">{title ?? `${namaste} 🙏`}</h1>
        <p className="mt-0.5 text-white/75 [overflow-wrap:anywhere]">{title ? `${namaste} · ` : ''}{ctx.role.name} · {ctx.tenant.name}</p>
        {children && <div className="mt-4">{children}</div>}
      </div>
    </section>
  );
}

async function purchaseSummary(tx: Tx) {
  const [b] = await tx<{ payable: string; overdue: string; overdue_bills: number; due_week: string; po_approvals: number; pay_approvals: number;
      pr_approvals: number; to_receive: number; month_bills: string }[]>`
    SELECT coalesce((SELECT sum(amount) FROM vendor_ledger), 0) AS payable,
           coalesce(sum(o.outstanding) FILTER (WHERE o.due_date < current_date), 0) AS overdue,
           count(*) FILTER (WHERE o.due_date < current_date)::int AS overdue_bills,
           coalesce(sum(o.outstanding) FILTER (WHERE o.due_date BETWEEN current_date AND current_date + 7), 0) AS due_week,
           (SELECT count(*) FROM purchase_orders WHERE status = 'pending_approval')::int AS po_approvals,
           (SELECT count(*) FROM vendor_payments WHERE status = 'pending_approval')::int AS pay_approvals,
           (SELECT count(*) FROM purchase_requests WHERE status = 'submitted')::int AS pr_approvals,
           (SELECT count(*) FROM purchase_orders WHERE status IN ('approved', 'sent', 'partly_received'))::int AS to_receive,
           coalesce((SELECT sum(total) FROM purchase_invoices WHERE status <> 'cancelled'
             AND invoice_date >= date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata')), 0) AS month_bills
    FROM (SELECT i.due_date, bl.outstanding FROM purchase_invoices i JOIN purchase_invoice_balances bl ON bl.invoice_id = i.id
          WHERE i.status = 'open' AND bl.outstanding > 0) o`;
  return b;
}

function PurchaseTiles({ ctx, t, b }: { ctx: TenantContext; t: T; b: Awaited<ReturnType<typeof purchaseSummary>> }) {
  const money = can(ctx.permissions, 'payments.view');
  const approve = can(ctx.permissions, 'purchase.approve');
  const approvals = (approve ? b.po_approvals + b.pr_approvals : 0) + (can(ctx.permissions, 'payments.approve') ? b.pay_approvals : 0);
  return (
    <section aria-labelledby="pu" className="mb-8">
      <SectionTitle id="pu">{t('dash.purchases')}</SectionTitle>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {money && <StatTile label={t('dash.weOwe')} value={inr(b.payable)} icon="wallet" href="/payments?tab=vendors" hint={t('dash.billsMonth', { amount: inr(b.month_bills) })} />}
        {money && <StatTile label={t('dash.overdueBills')} value={inr(b.overdue)} icon="alert" tone={Number(b.overdue) > 0 ? 'red' : 'green'} href="/payments?tab=due"
          hint={b.overdue_bills ? (b.overdue_bills === 1 ? t('dash.billsPayOne') : t('dash.billsPay', { count: b.overdue_bills })) : t('dash.nothingOverdue')} />}
        {money && <StatTile label={t('dash.due7')} value={inr(b.due_week)} icon="calendar" tone={Number(b.due_week) > 0 ? 'saffron' : 'green'} href="/payments?tab=due" />}
        {(approve || can(ctx.permissions, 'payments.approve')) && <StatTile label={t('dash.waitingApproval')} value={approvals} icon="check" tone={approvals ? 'saffron' : 'green'}
          href={approve ? '/purchases?tab=orders&status=pending_approval' : '/payments?tab=payments'} />}
        {(can(ctx.permissions, 'purchase.receive') || can(ctx.permissions, 'purchase.request')) && <StatTile label={t('dash.ordersToReceive')} value={b.to_receive} icon="truck" href="/purchases?tab=orders&status=open" />}
      </div>
    </section>
  );
}

async function orderSummary(tx: Tx, ctx: TenantContext, wids: string[]) {
  const [r] = await tx<{ approve: number; pack: number; on_way: number; outstanding: string; overdue: string; to_check: number; month: string }[]>`
    SELECT (SELECT count(*) FROM franchise_orders f JOIN outlets o ON o.id = f.outlet_id WHERE f.status = 'submitted' AND ${outletScope(tx, ctx)})::int AS approve,
           (SELECT count(*) FROM franchise_orders f JOIN outlets o ON o.id = f.outlet_id WHERE f.status = 'approved'
              AND (f.warehouse_id = ANY(${wids}::uuid[]) OR ${outletScope(tx, ctx)}))::int AS pack,
           (SELECT count(*) FROM franchise_orders f JOIN outlets o ON o.id = f.outlet_id WHERE f.status = 'dispatched' AND ${outletScope(tx, ctx)})::int AS on_way,
           coalesce((SELECT sum(b.outstanding) FROM franchise_invoices i JOIN franchise_invoice_balances b ON b.invoice_id = i.id JOIN outlets o ON o.id = i.outlet_id
              WHERE i.status = 'open' AND ${outletScope(tx, ctx)}), 0) AS outstanding,
           coalesce((SELECT sum(b.outstanding) FROM franchise_invoices i JOIN franchise_invoice_balances b ON b.invoice_id = i.id JOIN outlets o ON o.id = i.outlet_id
              WHERE i.status = 'open' AND i.due_date < current_date AND ${outletScope(tx, ctx)}), 0) AS overdue,
           (SELECT count(*) FROM franchise_payments p JOIN outlets o ON o.id = p.outlet_id WHERE p.status = 'pending' AND ${outletScope(tx, ctx)})::int AS to_check,
           coalesce((SELECT sum(f.total) FROM franchise_orders f JOIN outlets o ON o.id = f.outlet_id WHERE f.status NOT IN ('rejected','cancelled')
              AND f.created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') AND ${outletScope(tx, ctx)}), 0) AS month`;
  return r;
}

function OrderTiles({ ctx, t, o }: { ctx: TenantContext; t: T; o: Awaited<ReturnType<typeof orderSummary>> }) {
  const p = ctx.permissions;
  const office = can(p, 'payments.view');
  const mine = !office && can(p, 'orders.place');
  return (
    <section aria-labelledby="fo" className="mb-8">
      <SectionTitle id="fo">{mine ? t('dash.myOrders') : t('dash.outletOrders')}</SectionTitle>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {can(p, 'orders.approve') && <StatTile label={t('dash.toApprove')} value={o.approve} icon="clock" tone={o.approve ? 'saffron' : 'green'} href="/orders?tab=approve" />}
        {can(p, 'orders.dispatch') && <StatTile label={t('dash.toPack')} value={o.pack} icon="box" tone={o.pack ? 'saffron' : 'green'} href="/orders?tab=pack" />}
        {(can(p, 'orders.place') || can(p, 'orders.receive')) && <StatTile label={t('dash.onTheWay')} value={o.on_way} icon="truck" href="/orders?tab=receive" hint={o.on_way ? t('dash.confirmArrives') : undefined} />}
        {(office || mine) && <StatTile label={mine ? t('dash.dueHo') : t('dash.outletsOwe')} value={inr(o.outstanding)} icon="wallet" href="/dues?tab=invoices"
          hint={can(p, 'payments.record') && o.to_check ? (o.to_check === 1 ? t('dash.paymentsConfirmOne') : t('dash.paymentsConfirm', { count: o.to_check })) : t('dash.orderedMonth', { amount: inr(o.month) })} />}
        {(office || mine) && <StatTile label={t('dash.overdueDues')} value={inr(o.overdue)} icon="alert" tone={Number(o.overdue) > 0 ? 'red' : 'green'} href="/dues?tab=invoices" />}
      </div>
    </section>
  );
}

async function salesSummary(tx: Tx, ctx: TenantContext) {
  const [r] = await tx<{ today: string; month: string; units: string; entered: number; outlets: number; no_recipe: number; used: string; month_ex: string }[]>`
    WITH d AS (SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date AS today),
    e AS (SELECT x.* FROM sales_entries x JOIN outlets o ON o.id = x.outlet_id, d
          WHERE x.status = 'posted' AND x.business_date >= date_trunc('month', d.today) AND ${outletScope(tx, ctx)})
    SELECT coalesce((SELECT sum(net) FROM e, d WHERE e.business_date = d.today), 0) AS today,
           coalesce((SELECT sum(net) FROM e), 0) AS month,
           coalesce((SELECT sum(net - tax) FROM e), 0) AS month_ex,
           coalesce((SELECT sum(l.qty) FROM sales_lines l JOIN e ON e.id = l.entry_id, d WHERE e.business_date = d.today), 0) AS units,
           (SELECT count(DISTINCT outlet_id)::int FROM e, d WHERE e.business_date = d.today) AS entered,
           (SELECT count(*)::int FROM outlets o WHERE o.status = 'active' AND ${outletScope(tx, ctx)}) AS outlets,
           (SELECT count(*)::int FROM products p WHERE p.is_sellable AND p.status = 'active'
              AND NOT EXISTS (SELECT 1 FROM recipes rc WHERE rc.product_id = p.id AND rc.status = 'active')) AS no_recipe,
           coalesce((SELECT sum(c.qty * c.unit_cost) FROM sales_consumption c JOIN e ON e.id = c.entry_id), 0) AS used`;
  return r;
}

function SalesTiles({ ctx, t, s }: { ctx: TenantContext; t: T; s: Awaited<ReturnType<typeof salesSummary>> }) {
  const p = ctx.permissions;
  const missing = s.outlets - s.entered;
  const recipesOn = hasFeature(ctx.subscription?.features, 'recipes');
  return (
    <section aria-labelledby="sa" className="mb-8">
      <SectionTitle id="sa">{t('dash.sales')}</SectionTitle>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t('dash.salesToday')} value={inr(s.today)} icon="chef" href="/sales" hint={t('dash.sold', { count: Number(s.units) })} />
        <StatTile label={t('dash.salesMonth')} value={inr(s.month)} icon="chart" href="/sales" />
        {s.outlets > 1 && <StatTile label={t('dash.notEntered')} value={missing} icon="clock" tone={missing ? 'saffron' : 'green'} href="/sales" hint={t('dash.enteredOf', { entered: s.entered, outlets: s.outlets })} />}
        {recipesOn && (can(p, 'recipes.manage') || can(p, 'inventory.view')) && <StatTile label={t('dash.materialCost')} value={Number(s.month_ex) ? `${(Number(s.used) / Number(s.month_ex) * 100).toFixed(0)}%` : '—'}
          icon="box" href="/sales/consumption" hint={t('dash.thisMonth', { amount: inr(s.used) })} />}
        {recipesOn && can(p, 'recipes.manage') && s.no_recipe > 0 && <StatTile label={t('dash.noRecipe')} value={s.no_recipe} icon="alert" tone="red" href="/recipes" />}
      </div>
    </section>
  );
}

const SIMPLE_HOME_ROLES = ['franchise_owner', 'outlet_manager', 'cart_operator'];

export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ welcome?: string }> }) {
  const ctx = await requireTenant();
  const t = await getT();
  const { welcome } = await searchParams;
  const sample = DEMO_MODE && ctx.tenant.isDemo ? samplePreview(ctx.role.code) : null;
  const stockOn = can(ctx.permissions, 'inventory.view');

  const data = await withTenant(ctx, async (tx) => {
    const locs = stockOn ? await myLocations(tx, ctx) : [];
    const wids = locs.filter((l) => l.type === 'warehouse').map((l) => l.id);
    const [stock] = locs.length ? await tx<{ value: string; low: number; out: number; expiring: number; wastage: string; last_count: Date | null }[]>`
      SELECT coalesce((SELECT sum(b.qty * b.avg_cost) FROM stock_balances b WHERE ${inLocations(tx, locs)}), 0) AS value,
             (SELECT count(*)::int FROM products p CROSS JOIN (SELECT DISTINCT location_id AS id FROM stock_balances WHERE location_type = 'warehouse' AND location_id = ANY(${wids}::uuid[])) AS w
                LEFT JOIN stock_balances b ON b.product_id = p.id AND b.location_type = 'warehouse' AND b.location_id = w.id
                WHERE p.status = 'active' AND p.product_type <> 'finished' AND p.reorder_level > 0 AND coalesce(b.qty, 0) <= p.reorder_level) AS low,
             (SELECT count(*)::int FROM stock_balances b WHERE b.qty = 0 AND ${inLocations(tx, locs)}) AS out,
             (SELECT count(*)::int FROM stock_batch_balances b JOIN stock_batches sb ON sb.id = b.batch_id
                WHERE b.qty > 0 AND sb.expiry_date <= current_date + 7 AND ${inLocations(tx, locs)}) AS expiring,
             coalesce((SELECT -sum(l.value) FROM stock_ledger l JOIN stock_movements m ON m.id = l.movement_id
                WHERE m.movement_type = 'wastage' AND l.created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') AND ${inLocations(tx, locs, 'l')}), 0) AS wastage,
             (SELECT max(m.created_at) FROM stock_movements m WHERE m.movement_type = 'count'
                AND (m.to_id = ANY(${locs.map((l) => l.id)}::uuid[]))) AS last_count` : [];
    const recent = locs.length ? await tx`
      SELECT m.id, m.number, m.movement_type, m.created_at, u.full_name AS by, coalesce(tw.name, tou.name, fw.name, fo.name) AS place
      FROM stock_movements m LEFT JOIN users u ON u.id = m.created_by
      LEFT JOIN warehouses tw ON m.to_type = 'warehouse' AND tw.id = m.to_id LEFT JOIN outlets tou ON m.to_type = 'outlet' AND tou.id = m.to_id
      LEFT JOIN warehouses fw ON m.from_type = 'warehouse' AND fw.id = m.from_id LEFT JOIN outlets fo ON m.from_type = 'outlet' AND fo.id = m.from_id
      WHERE m.from_id = ANY(${locs.map((l) => l.id)}::uuid[]) OR m.to_id = ANY(${locs.map((l) => l.id)}::uuid[])
      ORDER BY m.created_at DESC LIMIT 6` : [];
    const ordersOn = hasFeature(ctx.subscription?.features, 'franchise_ordering')
      && (['orders.place', 'orders.approve', 'orders.dispatch', 'orders.receive', 'payments.view'] as Permission[]).some((x) => can(ctx.permissions, x));
    const orders = ordersOn ? await orderSummary(tx, ctx, wids) : null;
    const sales = can(ctx.permissions, 'sales.record') || can(ctx.permissions, 'sales.import') ? await salesSummary(tx, ctx) : null;
    if (SIMPLE_HOME_ROLES.includes(ctx.role.code ?? '') || !can(ctx.permissions, 'dashboard.view')) return { locs, stock, recent, counts: null, activity: [], buy: null, orders, sales };

    const [counts] = await tx`
      SELECT (SELECT count(*) FROM memberships WHERE status = 'active')::int AS active_staff,
             (SELECT count(*) FROM brands WHERE status = 'active')::int AS brands,
             (SELECT count(*) FROM outlets o WHERE o.status = 'active' AND ${outletScope(tx, ctx)})::int AS outlets,
             (SELECT count(*) FROM warehouses w WHERE w.status = 'active' AND ${warehouseScope(tx, ctx)})::int AS warehouses,
             (SELECT count(*) FROM vendors WHERE status = 'active')::int AS vendors,
             (SELECT count(*) FROM products WHERE status = 'active' AND product_type <> 'finished')::int AS materials,
             (SELECT count(*) FROM products WHERE status = 'active' AND is_sellable)::int AS menu_items`;
    const activity = can(ctx.permissions, 'audit.view') ? await tx`
      SELECT a.id, a.action, a.entity, a.created_at, u.full_name
      FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.action NOT IN ('auth.login', 'auth.logout') ORDER BY a.id DESC LIMIT 6` : [];
    const buy = (can(ctx.permissions, 'payments.view') || can(ctx.permissions, 'purchase.request') || can(ctx.permissions, 'purchase.approve') || can(ctx.permissions, 'purchase.receive'))
      ? await purchaseSummary(tx) : null;
    return { locs, stock, recent, counts, activity, buy, orders, sales };
  });
  const exp = hasFeature(ctx.subscription?.features, 'expenses') && (can(ctx.permissions, 'expenses.record') || can(ctx.permissions, 'expenses.approve'))
    ? await withTenant(ctx, (tx) => expenseSummary(tx, ctx)) : null;
  const expenseTiles = exp && (
    <section aria-labelledby="ex" className="mb-8">
      <SectionTitle id="ex">{t('dash.expenses')}</SectionTitle>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t('dash.expensesMonth')} value={inr(exp.month)} icon="receipt" href="/expenses" hint={t('dash.approved')} />
        <StatTile label={t('dash.expensesApprove')} value={exp.pending} icon="clock" tone={exp.pending ? 'saffron' : 'green'} href="/expenses?tab=approve" />
      </div>
    </section>
  );
  // Risk (Head Office and area managers only; franchise roles never hold risk.view). Outlet alerts follow the person's outlet scope.
  const risk = data.counts && hasFeature(ctx.subscription?.features, 'fraud_detection') && can(ctx.permissions, 'risk.view')
    ? (await withTenant(ctx, (tx) => tx<{ open: number; high: number; outlets: number; investigations: number }[]>`
        WITH o AS (SELECT o.id FROM outlets o WHERE ${outletScope(tx, ctx)})
        SELECT (SELECT count(*) FROM risk_alerts a WHERE a.status IN ('open','investigating') AND (a.outlet_id IS NULL OR a.outlet_id IN (SELECT id FROM o)))::int AS open,
               (SELECT count(*) FROM risk_alerts a WHERE a.status IN ('open','investigating') AND a.severity = 'high' AND (a.outlet_id IS NULL OR a.outlet_id IN (SELECT id FROM o)))::int AS high,
               (SELECT count(*) FROM outlet_risk_scores s WHERE s.score >= 50 AND s.outlet_id IN (SELECT id FROM o))::int AS outlets,
               (SELECT count(*) FROM investigations v WHERE v.status = 'open' AND (v.outlet_id IS NULL OR v.outlet_id IN (SELECT id FROM o)))::int AS investigations`))[0]
    : null;
  const riskTiles = risk && (
    <section aria-labelledby="rk" className="mb-8">
      <SectionTitle id="rk">{t('dash.risk')}</SectionTitle>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t('dash.openAlerts')} value={risk.open} icon="alert" tone={risk.open ? 'red' : 'green'} href="/risk" />
        <StatTile label={t('dash.highSeverity')} value={risk.high} icon="alert" tone={risk.high ? 'red' : 'green'} href="/risk?severity=high" />
        <StatTile label={t('dash.highRiskOutlets')} value={risk.outlets} icon="store" tone={risk.outlets ? 'saffron' : 'green'} href="/risk" hint={t('dash.riskScore')} />
        <StatTile label={t('dash.openInvestigations')} value={risk.investigations} icon="search" tone={risk.investigations ? 'saffron' : 'green'} href="/risk#investigations" />
      </div>
    </section>
  );
  const sub = ctx.subscription;
  const vendorsOn = can(ctx.permissions, 'vendors.view') && hasFeature(sub?.features, 'vendors');
  const s = data.stock;

  const stockTiles = s && (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <StatTile label={t('dash.stockValue')} value={inr(s.value)} icon="wallet" href="/stock" hint={data.locs.length === 1 ? t('dash.locationsOne') : t('dash.locations', { count: data.locs.length })} />
      {data.locs.some((l) => l.type === 'warehouse')
        ? <StatTile label={t('dash.lowStock')} value={s.low} icon="alert" tone={s.low ? 'red' : 'green'} href="/stock?tab=low" hint={s.low ? t('dash.belowReorder') : t('dash.allGood')} />
        : <StatTile label={t('dash.outOfStock')} value={s.out} icon="alert" tone={s.out ? 'red' : 'green'} href="/stock?zero=1" />}
      <StatTile label={t('dash.expiring7')} value={s.expiring} icon="calendar" tone={s.expiring ? 'saffron' : 'green'} href="/stock?tab=expiry" />
      <StatTile label={t('dash.wastageMonth')} value={inr(s.wastage)} icon="trash" tone={Number(s.wastage) > 0 ? 'red' : 'green'}
        href="/stock/movements?type=wastage" hint={s.last_count ? t('dash.lastCount', { when: fmtDateTime(s.last_count, t.locale) }) : t('dash.noCount')} />
    </div>
  );
  const recentList = data.recent.length > 0 && (
    <section className="mb-8" aria-labelledby="rs">
      <SectionTitle id="rs" action={<Link href="/stock/movements" className="font-semibold text-brand-700 underline">{t('common.viewAll')}</Link>}>{t('dash.recentStock')}</SectionTitle>
      <Card className="p-0 sm:p-0">
        <ul className="divide-y divide-line">
          {data.recent.map((m) => (
            <li key={m.id}>
              <Link href={`/stock/movements/${m.id}`} className="flex items-center gap-3 px-4 py-3 transition hover:bg-saffron-50/50">
                <span className={cx('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl', TONE_BG[TYPE_TONE[m.movement_type]])}><Icon name={TYPE_ICON[m.movement_type] ?? 'box'} className="h-5 w-5" /></span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2"><span className="truncate font-semibold">{t.dyn(`movement.${m.movement_type}`, MOVEMENT_LABELS[m.movement_type] ?? m.movement_type)}</span><span className="shrink-0 font-mono text-xs text-muted">{m.number}</span></span>
                  <span className="block truncate text-sm text-muted">{m.place} · {fmtDateTime(m.created_at, t.locale)}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );

  // Franchise owners and outlet staff: big buttons, their stock, nothing else.
  if (!data.counts) {
    return (
      <>
        <Hero ctx={ctx} t={t} />
        <section className="mb-8" aria-labelledby="qa"><SectionTitle id="qa">{t('dash.whatToDo')}</SectionTitle><QuickActions ctx={ctx} t={t} /></section>
        {data.sales && <SalesTiles ctx={ctx} t={t} s={data.sales} />}
        {data.orders && <OrderTiles ctx={ctx} t={t} o={data.orders} />}
        {expenseTiles}
        {stockTiles && <section className="mb-8" aria-labelledby="ms"><SectionTitle id="ms">{t('dash.myStock')}</SectionTitle>{stockTiles}</section>}
        {recentList}
        {sample && <SampleBlock preview={sample} />}
      </>
    );
  }
  const c = data.counts;

  return (
    <>
      <Hero ctx={ctx} t={t} title={ctx.role.code === 'brand_admin' ? t('dash.headOffice') : t('dash.roleDashboard', { role: ctx.role.name })} />
      {welcome && <div className="mb-5"><Alert tone="green" title={t('dash.welcomeTitle')}>{t('dash.welcomeBody')}</Alert></div>}

      <section aria-labelledby="qa" className="mb-8">
        <SectionTitle id="qa">{t('dash.quickActions')}</SectionTitle>
        <QuickActions ctx={ctx} t={t} hidePending />
      </section>

      {stockTiles && <section aria-labelledby="st" className="mb-8"><SectionTitle id="st">{t('dash.stock')}</SectionTitle>{stockTiles}</section>}

      <section aria-labelledby="ov" className="mb-8">
        <SectionTitle id="ov">{t('dash.business')}</SectionTitle>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {can(ctx.permissions, 'outlets.view') && <StatTile label={t('dash.activeOutlets')} value={c.outlets} icon="store" href="/outlets" />}
          {can(ctx.permissions, 'inventory.move') && <StatTile label={t('dash.warehouses')} value={c.warehouses} icon="warehouse" href="/warehouses" />}
          {vendorsOn && <StatTile label={t('dash.activeVendors')} value={c.vendors} icon="truck" href="/vendors" />}
          {can(ctx.permissions, 'products.view') && <StatTile label={t('dash.stockItems')} value={c.materials} icon="tag" href="/products" />}
          {can(ctx.permissions, 'products.view') && <StatTile label={t('dash.menuItems')} value={c.menu_items} icon="chef" href="/products?type=finished" />}
          {can(ctx.permissions, 'users.view') && <StatTile label={t('dash.activeStaff')} value={c.active_staff} icon="users" href="/users" />}
          {can(ctx.permissions, 'settings.manage') && <StatTile label={t('dash.brands')} value={c.brands} icon="building" href="/brands" />}
          <StatTile label={t('dash.plan')} value={sub?.planName ?? t('common.none')} icon="sparkle" tone="saffron"
            hint={sub ? t(sub.status === 'trialing' ? 'dash.trialUntil' : 'dash.renews', { date: fmtDate(sub.status === 'trialing' ? sub.trialEndsAt : sub.periodEnd, t.locale) }) : undefined} />
        </div>
      </section>

      {data.sales && <SalesTiles ctx={ctx} t={t} s={data.sales} />}

      {data.orders && <OrderTiles ctx={ctx} t={t} o={data.orders} />}

      {data.buy && <PurchaseTiles ctx={ctx} t={t} b={data.buy} />}

      {expenseTiles}

      {riskTiles}

      {recentList}

      {sample && <SampleBlock preview={sample} />}

      {data.activity.length > 0 && (
        <section aria-labelledby="ra">
          <SectionTitle id="ra" action={<Link href="/audit" className="font-semibold text-brand-700 underline">{t('common.viewAll')}</Link>}>{t('dash.recentActivity')}</SectionTitle>
          <Card className="p-0 sm:p-0">
            <ul className="divide-y divide-line">
              {data.activity.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <span className="min-w-0"><span className="font-medium">{describeAudit(a.action, a.entity, t)}</span>
                    <span className="text-muted"> · {a.full_name ?? t('common.system')}</span></span>
                  <span className="text-sm text-muted">{fmtDateTime(a.created_at, t.locale)}</span>
                </li>
              ))}
            </ul>
          </Card>
        </section>
      )}
    </>
  );
}
