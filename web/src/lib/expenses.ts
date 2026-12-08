// Expenses (outlet, warehouse, head office) with maker ≠ checker approval, recurring templates, budgets, and the P&L.
// The database enforces the same rules (migrations/0011_expenses.sql); these functions give the plain-English messages.
import type { Tx } from './db';
import { UserError } from './errors';
import { locKey, myLocations } from './inventory';
import { can } from './permissions';
import { nextNumber, notify, PAYMENT_METHODS } from './purchasing';
import { istToday } from './sales';
import { isOutletOnly, outletScope, warehouseScope } from './scope';
import type { TenantContext } from './session';

type Tone = 'green' | 'red' | 'blue' | 'amber' | 'gray';
export const EXPENSE_STATUS: Record<string, [string, Tone]> = {
  pending: ['Waiting for approval', 'amber'], approved: ['Approved', 'green'], rejected: ['Rejected', 'red'], reversed: ['Reversed', 'gray'],
};
export const EXPENSE_METHODS = PAYMENT_METHODS; // same keys as the expenses.payment_method check
export const HEAD_OFFICE = 'head_office';

/** Outlet staff and franchise owners: their own outlets only. */
const outletOnly = isOutletOnly;
/** Head Office staff with no outlet restriction see head-office expenses. */
export const isHeadOffice = (ctx: TenantContext) => !outletOnly(ctx) && ctx.scope.outletIds.length === 0;

export type ExpenseLocation = { key: string; type: 'outlet' | 'warehouse' | 'head_office'; id: string | null; name: string };

/** Places this person may record expenses for (and see). */
export async function expenseLocations(tx: Tx, ctx: TenantContext): Promise<ExpenseLocation[]> {
  const locs = (await myLocations(tx, ctx)).map((l) => ({ key: l.key, type: l.type, id: l.id, name: l.name }));
  return isHeadOffice(ctx) ? [{ key: HEAD_OFFICE, type: 'head_office', id: null, name: 'Head office' }, ...locs] : locs;
}

/** SQL condition: expense row `e` is inside the person's scope. */
export function expenseScope(tx: Tx, ctx: TenantContext) {
  return tx`(
    (e.location_type = 'outlet' AND e.outlet_id IN (SELECT o.id FROM outlets o WHERE ${outletScope(tx, ctx)}))
    OR (${!outletOnly(ctx)}::boolean AND e.location_type = 'warehouse' AND e.warehouse_id IN (SELECT w.id FROM warehouses w WHERE ${warehouseScope(tx, ctx)}))
    OR (${isHeadOffice(ctx)}::boolean AND e.location_type = 'head_office'))`;
}

const locCols = (l: ExpenseLocation) => ({
  location_type: l.type, outlet_id: l.type === 'outlet' ? l.id : null, warehouse_id: l.type === 'warehouse' ? l.id : null,
});
function pickLocation(locs: ExpenseLocation[], key: string) {
  const l = locs.find((x) => x.key === key);
  if (!l) throw new UserError('Choose one of your places (outlet, warehouse or head office).');
  return l;
}
const r2 = (n: number) => Math.round(n * 100) / 100;

export async function expenseSettings(tx: Tx) {
  const [s] = await tx`SELECT auto_approve_below FROM expense_settings WHERE tenant_id = current_tenant_id()`;
  return { autoApproveBelow: Number(s?.auto_approve_below ?? 0) };
}

/** Same place + amount + date + paid-to as an expense that still counts. Saving it again needs a yes. */
export class DuplicateExpense extends UserError {
  constructor(public number: string) {
    super(`${number} looks the same (same place, amount, date and paid to). If this is really a second expense, tick “Yes, this is a different expense” and save again.`);
  }
}

export type ExpenseInput = {
  key: string; location: string; categoryId: string; date: string; amount: number; gst?: number; method: string; paidTo: string;
  reference?: string; notes?: string; confirmDuplicate?: boolean;
};

export async function recordExpense(tx: Tx, ctx: TenantContext, x: ExpenseInput) {
  const [done] = await tx<{ id: string; number: string; status: string }[]>`SELECT id, number, status FROM expenses WHERE idempotency_key = ${x.key}`;
  if (done) return { ...done, replay: true };
  if (!can(ctx.permissions, 'expenses.record')) throw new UserError('You cannot add expenses.');
  const loc = pickLocation(await expenseLocations(tx, ctx), x.location);
  const amount = r2(x.amount), gst = r2(x.gst ?? 0);
  if (!(amount > 0) || amount > 1e8) throw new UserError('Enter the amount paid.');
  if (gst < 0 || gst >= amount) throw new UserError('GST must be less than the amount paid.');
  if (!(x.method in EXPENSE_METHODS)) throw new UserError('Choose how it was paid.');
  const paidTo = x.paidTo.trim();
  if (!paidTo) throw new UserError('Enter who was paid.');
  const today = istToday();
  if (x.date > today) throw new UserError('The expense date cannot be in the future.');
  if (x.date < `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`) throw new UserError('Expenses older than one year cannot be added here.');
  const [cat] = await tx`SELECT id FROM expense_categories WHERE id = ${x.categoryId} AND status = 'active'`;
  if (!cat) throw new UserError('Choose a category.');
  const c = locCols(loc);
  if (!x.confirmDuplicate) {
    const [dup] = await tx<{ number: string }[]>`
      SELECT number FROM expenses WHERE status IN ('pending','approved') AND location_type = ${c.location_type}
        AND outlet_id IS NOT DISTINCT FROM ${c.outlet_id}::uuid AND warehouse_id IS NOT DISTINCT FROM ${c.warehouse_id}::uuid
        AND amount = ${amount} AND expense_date = ${x.date} AND lower(trim(paid_to)) = lower(${paidTo}) LIMIT 1`;
    if (dup) throw new DuplicateExpense(dup.number);
  }
  const { autoApproveBelow } = await expenseSettings(tx);
  const auto = amount < autoApproveBelow;
  const number = await nextNumber(tx, 'expense', 'EXP-');
  const [e] = await tx<{ id: string }[]>`
    INSERT INTO expenses (tenant_id, number, location_type, outlet_id, warehouse_id, category_id, expense_date, amount, gst_amount, payment_method,
                          paid_to, reference, notes, status, decision_note, decided_at, idempotency_key, created_by)
    VALUES (${ctx.tenantId}, ${number}, ${c.location_type}, ${c.outlet_id}, ${c.warehouse_id}, ${x.categoryId}, ${x.date}, ${amount}, ${gst}, ${x.method},
            ${paidTo.slice(0, 120)}, ${x.reference?.slice(0, 60) ?? null}, ${(x.notes ?? '').slice(0, 1000)}, ${auto ? 'approved' : 'pending'},
            ${auto ? `Approved automatically (below ₹${autoApproveBelow})` : null}, ${auto ? new Date() : null}, ${x.key}, ${ctx.userId})
    RETURNING id`;
  if (!auto) {
    await notify(tx, ctx, { audience: 'expenses.approve', kind: 'expense_pending', title: `Expense to approve: ${loc.name}`,
      body: `${number} · ₹${amount.toLocaleString('en-IN')} · ${paidTo}`, link: `/expenses/${e.id}`, dedupe: `expense:${e.id}:pending`,
      outletId: c.outlet_id ?? undefined });
  }
  return { id: e.id, number, status: auto ? 'approved' : 'pending', replay: false };
}

/** Approve / reject a pending expense, or reverse an approved one. Never by the person who recorded it. */
export async function decideExpense(tx: Tx, ctx: TenantContext, id: string, decision: 'approved' | 'rejected' | 'reversed', note?: string) {
  if (!can(ctx.permissions, 'expenses.approve')) throw new UserError('You cannot approve expenses.');
  const [e] = await tx<{ id: string; status: string; created_by: string | null; number: string; amount: string; paid_to: string }[]>`
    SELECT e.id, e.status, e.created_by, e.number, e.amount, e.paid_to FROM expenses e WHERE e.id = ${id} AND ${expenseScope(tx, ctx)} FOR UPDATE`;
  if (!e) throw new UserError('Expense not found.');
  if (e.created_by === ctx.userId) throw new UserError('You recorded this expense. Someone else must approve, reject or reverse it.');
  const n = note?.trim() || null;
  if (decision === 'reversed') {
    if (e.status !== 'approved') throw new UserError('Only an approved expense can be reversed.');
    if (!n) throw new UserError('Write why this expense is being reversed.');
    await tx`UPDATE expenses SET status = 'reversed', reversal_note = ${n}, reversed_by = ${ctx.userId}, reversed_at = now() WHERE id = ${id}`;
    return;
  }
  if (e.status !== 'pending') throw new UserError('This expense has already been decided. Reload the page.');
  if (decision === 'rejected' && !n) throw new UserError('Write why it is rejected.');
  await tx`UPDATE expenses SET status = ${decision}, decision_note = ${n}, decided_by = ${ctx.userId}, decided_at = now() WHERE id = ${id}`;
  // Tell the person who recorded it (monthly expenses have no maker).
  if (e.created_by) {
    await notify(tx, ctx, { audience: 'expenses.record', kind: `expense_${decision}`, userId: e.created_by, link: `/expenses/${id}`,
      title: `Your expense ${e.number} was ${decision === 'approved' ? 'approved' : 'rejected'}`,
      body: `₹${Number(e.amount).toLocaleString('en-IN')} · ${e.paid_to}${n ? ` · ${n}` : ''}`, dedupe: `expense:${id}:${decision}` });
  }
}

// ---------- bill photo after saving ----------
/** The person who recorded it, or an approver, may attach the bill once (the database keeps it fixed after that). */
export async function canAttachBill(tx: Tx, ctx: TenantContext, id: string) {
  const [e] = await tx<{ created_by: string | null; bill_document_id: string | null }[]>`
    SELECT e.created_by, e.bill_document_id FROM expenses e WHERE e.id = ${id} AND ${expenseScope(tx, ctx)}`;
  if (!e || e.bill_document_id) return false;
  return can(ctx.permissions, 'expenses.approve') || (e.created_by === ctx.userId && can(ctx.permissions, 'expenses.record'));
}

// ---------- categories (head office) ----------
/** Head Office staff who approve expenses or manage settings can add, rename and turn off categories. Never deleted. */
export const canManageCategories = (ctx: TenantContext) =>
  isHeadOffice(ctx) && (can(ctx.permissions, 'expenses.approve') || can(ctx.permissions, 'settings.manage'));

export async function saveCategory(tx: Tx, ctx: TenantContext, x: { id?: string; name?: string; status?: 'active' | 'archived' }) {
  if (!canManageCategories(ctx)) throw new UserError('Only Head Office can change expense categories.');
  const name = x.name?.trim().replace(/\s+/g, ' ');
  if (name !== undefined && (name.length < 2 || name.length > 60)) throw new UserError('Category name must be 2 to 60 letters.');
  if (name !== undefined) {
    const [dup] = await tx`SELECT 1 FROM expense_categories WHERE lower(name) = lower(${name}) AND id IS DISTINCT FROM ${x.id ?? null}::uuid`;
    if (dup) throw new UserError(`“${name}” already exists. Turn it on again instead of adding it twice.`);
  }
  if (!x.id) {
    if (!name) throw new UserError('Enter the category name.');
    const [r] = await tx<{ id: string }[]>`INSERT INTO expense_categories (tenant_id, name) VALUES (${ctx.tenantId}, ${name}) RETURNING id`;
    return r.id;
  }
  const [r] = await tx<{ id: string }[]>`
    UPDATE expense_categories SET name = coalesce(${name ?? null}, name), status = coalesce(${x.status ?? null}, status) WHERE id = ${x.id} RETURNING id`;
  if (!r) throw new UserError('Category not found.');
  return r.id;
}

// ---------- recurring templates ----------
export async function addRecurring(tx: Tx, ctx: TenantContext, x: {
  name: string; location: string; categoryId: string; amount: number; gst?: number; method: string; paidTo: string; day: number; startsOn: string;
}) {
  if (!can(ctx.permissions, 'expenses.approve')) throw new UserError('Only people who approve expenses can set up monthly expenses.');
  const loc = pickLocation(await expenseLocations(tx, ctx), x.location);
  if (!(x.day >= 1 && x.day <= 28)) throw new UserError('Day of the month must be 1 to 28.');
  const gst = r2(x.gst ?? 0);
  if (!(x.amount > 0) || gst < 0 || gst >= x.amount) throw new UserError('Enter the amount; GST must be less than it.');
  if (!(x.method in EXPENSE_METHODS)) throw new UserError('Choose how it is paid.');
  const c = locCols(loc);
  const [r] = await tx<{ id: string }[]>`
    INSERT INTO recurring_expenses (tenant_id, name, location_type, outlet_id, warehouse_id, category_id, amount, gst_amount, payment_method, paid_to, day_of_month, starts_on, created_by)
    VALUES (${ctx.tenantId}, ${x.name.trim()}, ${c.location_type}, ${c.outlet_id}, ${c.warehouse_id}, ${x.categoryId}, ${r2(x.amount)}, ${gst}, ${x.method},
            ${x.paidTo.trim()}, ${x.day}, ${x.startsOn}, ${ctx.userId}) RETURNING id`;
  return r.id;
}

// ---------- budgets ----------
export async function setBudget(tx: Tx, ctx: TenantContext, x: { period: string; location: string; categoryId: string; amount: number }) {
  if (!can(ctx.permissions, 'expenses.approve')) throw new UserError('Only people who approve expenses can set budgets.');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(x.period)) throw new UserError('Choose the month.');
  if (!(x.amount >= 0) || x.amount > 1e9) throw new UserError('Enter the budget amount.');
  const c = locCols(pickLocation(await expenseLocations(tx, ctx), x.location));
  await tx`UPDATE budgets SET status = 'replaced' WHERE status = 'active' AND period = ${x.period} AND category_id = ${x.categoryId}
           AND location_type = ${c.location_type} AND outlet_id IS NOT DISTINCT FROM ${c.outlet_id}::uuid AND warehouse_id IS NOT DISTINCT FROM ${c.warehouse_id}::uuid`;
  await tx`INSERT INTO budgets (tenant_id, period, category_id, location_type, outlet_id, warehouse_id, amount, created_by)
           VALUES (${ctx.tenantId}, ${x.period}, ${x.categoryId}, ${c.location_type}, ${c.outlet_id}, ${c.warehouse_id}, ${r2(x.amount)}, ${ctx.userId})`;
}

/** Budgets for one month with what was spent (approved expenses, GST included), inside the person's scope. */
export async function budgetRows(tx: Tx, ctx: TenantContext, period: string) {
  const rows = await tx<{ id: string; category: string; place: string; amount: string; spent: string }[]>`
    SELECT e.id, c.name AS category, coalesce(o.name, w.name, 'Head office') AS place, e.amount,
           coalesce((SELECT sum(x.amount) FROM expenses x WHERE x.status = 'approved' AND to_char(x.expense_date, 'YYYY-MM') = e.period
              AND x.category_id = e.category_id AND x.location_type = e.location_type
              AND x.outlet_id IS NOT DISTINCT FROM e.outlet_id AND x.warehouse_id IS NOT DISTINCT FROM e.warehouse_id), 0) AS spent
    FROM budgets e JOIN expense_categories c ON c.id = e.category_id
    LEFT JOIN outlets o ON o.id = e.outlet_id LEFT JOIN warehouses w ON w.id = e.warehouse_id
    WHERE e.status = 'active' AND e.period = ${period} AND ${expenseScope(tx, ctx)}
    ORDER BY place, c.sort_order, c.name`;
  return rows.map((r) => ({ ...r, amount: Number(r.amount), spent: Number(r.spent), over: Number(r.spent) > Number(r.amount) }));
}

// ---------- P&L ----------
export type PnlRow = {
  key: string; type: 'outlet' | 'warehouse' | 'head_office'; name: string;
  sales: number; franchiseIncome: number; income: number;
  recipeCost: number; actualUse: number; dispatchCost: number; materialCost: number; byRecipe: boolean;
  wastage: number; expenses: Record<string, number>; expenseTotal: number; gross: number; net: number;
};

/** Places whose P&L this person may see: outlets in scope; warehouses and head office for Head Office staff only. */
export async function pnlLocations(tx: Tx, ctx: TenantContext): Promise<ExpenseLocation[]> {
  const o = await tx<{ id: string; name: string }[]>`SELECT o.id, o.name FROM outlets o WHERE ${outletScope(tx, ctx)} ORDER BY o.name`;
  const w = outletOnly(ctx) ? [] : await tx<{ id: string; name: string }[]>`SELECT w.id, w.name FROM warehouses w WHERE ${warehouseScope(tx, ctx)} ORDER BY w.name`;
  return [
    ...(isHeadOffice(ctx) ? [{ key: HEAD_OFFICE, type: 'head_office' as const, id: null, name: 'Head office' }] : []),
    ...w.map((x) => ({ key: locKey('warehouse', x.id), type: 'warehouse' as const, ...x })),
    ...o.map((x) => ({ key: locKey('outlet', x.id), type: 'outlet' as const, ...x })),
  ];
}

/**
 * Profit and loss per place for [from, to] (IST dates). Everything before GST.
 *   Outlet:    income = sales (net − GST). Material = actual use from the stock ledger (used/issued, count and adjustment
 *              differences); when an outlet recorded no stock use at all, the recipe figure is used instead (byRecipe).
 *   Warehouse: income = franchise invoices (subtotal) for orders it supplied. Material = cost of stock dispatched + its own use.
 *   Head office: expenses only.
 * Wastage is the stock value written off as wastage. Gross = income − material − wastage; net = gross − approved expenses (before GST).
 * Summing places is a fair consolidated view: what a franchise outlet pays Head Office is income at the warehouse and material at the outlet.
 */
export async function computePnl(tx: Tx, ctx: TenantContext, p: { from: string; to: string; location?: string }) {
  const all = await pnlLocations(tx, ctx);
  const locs = all.some((l) => l.key === p.location) ? all.filter((l) => l.key === p.location) : all; // unknown / out-of-scope key = all
  const oids = locs.filter((l) => l.type === 'outlet').map((l) => l.id!);
  const wids = locs.filter((l) => l.type === 'warehouse').map((l) => l.id!);
  const ho = locs.some((l) => l.type === 'head_office');
  const [sales, recipe, ledger, fi, ex] = await Promise.all([
    tx<{ id: string; v: string }[]>`SELECT outlet_id AS id, sum(net - tax) AS v FROM sales_entries
      WHERE status = 'posted' AND outlet_id = ANY(${oids}::uuid[]) AND business_date BETWEEN ${p.from} AND ${p.to} GROUP BY outlet_id`,
    tx<{ id: string; v: string }[]>`SELECT e.outlet_id AS id, sum(c.qty * c.unit_cost) AS v FROM sales_consumption c JOIN sales_entries e ON e.id = c.entry_id
      WHERE e.status = 'posted' AND e.outlet_id = ANY(${oids}::uuid[]) AND e.business_date BETWEEN ${p.from} AND ${p.to} GROUP BY e.outlet_id`,
    tx<{ t: string; id: string; used: string | null; wasted: string | null; dispatched: string | null }[]>`
      SELECT l.location_type AS t, l.location_id AS id,
             -sum(l.value) FILTER (WHERE coalesce(o.movement_type, m.movement_type) IN ('issue','count','adjustment')) AS used,
             -sum(l.value) FILTER (WHERE coalesce(o.movement_type, m.movement_type) = 'wastage') AS wasted,
             -sum(l.value) FILTER (WHERE coalesce(o.movement_type, m.movement_type) = 'dispatch') AS dispatched
      FROM stock_ledger l JOIN stock_movements m ON m.id = l.movement_id LEFT JOIN stock_movements o ON o.id = m.reverses_movement_id
      WHERE ((l.location_type = 'outlet' AND l.location_id = ANY(${oids}::uuid[])) OR (l.location_type = 'warehouse' AND l.location_id = ANY(${wids}::uuid[])))
        AND (l.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN ${p.from} AND ${p.to}
      GROUP BY 1, 2`,
    tx<{ id: string; v: string }[]>`SELECT f.warehouse_id AS id, sum(i.subtotal) AS v FROM franchise_invoices i JOIN franchise_orders f ON f.id = i.order_id
      WHERE i.status <> 'cancelled' AND f.warehouse_id = ANY(${wids}::uuid[]) AND i.invoice_date BETWEEN ${p.from} AND ${p.to} GROUP BY f.warehouse_id`,
    tx<{ t: string; id: string | null; cat: string; v: string }[]>`
      SELECT e.location_type AS t, coalesce(e.outlet_id, e.warehouse_id) AS id, c.name AS cat, sum(e.amount - e.gst_amount) AS v
      FROM expenses e JOIN expense_categories c ON c.id = e.category_id
      WHERE e.status = 'approved' AND e.expense_date BETWEEN ${p.from} AND ${p.to}
        AND (e.outlet_id = ANY(${oids}::uuid[]) OR e.warehouse_id = ANY(${wids}::uuid[]) OR (${ho}::boolean AND e.location_type = 'head_office'))
      GROUP BY 1, 2, 3`,
  ]);
  const val = (rows: { id: string; v: string }[], id: string | null) => Number(rows.find((r) => r.id === id)?.v ?? 0);
  const rows: PnlRow[] = locs.map((l) => {
    const lg = ledger.find((r) => r.t === l.type && r.id === l.id);
    const expenses: Record<string, number> = {};
    for (const e of ex) if (e.t === l.type && e.id === l.id) expenses[e.cat] = Number(e.v);
    return pnlRow(l, {
      sales: l.type === 'outlet' ? val(sales, l.id) : 0, franchiseIncome: l.type === 'warehouse' ? val(fi, l.id) : 0,
      recipeCost: l.type === 'outlet' ? val(recipe, l.id) : 0, actualUse: Number(lg?.used ?? 0), dispatchCost: Number(lg?.dispatched ?? 0),
      wastage: Number(lg?.wasted ?? 0), expenses,
    });
  });
  const categories = [...new Set(ex.map((e) => e.cat))].sort();
  const sum = (k: keyof PnlRow) => r2(rows.reduce((a, r) => a + (r[k] as number), 0));
  const expenses: Record<string, number> = {};
  for (const c of categories) expenses[c] = r2(rows.reduce((a, r) => a + (r.expenses[c] ?? 0), 0));
  const totals = {
    sales: sum('sales'), franchiseIncome: sum('franchiseIncome'), income: sum('income'), recipeCost: sum('recipeCost'), actualUse: sum('actualUse'),
    dispatchCost: sum('dispatchCost'), materialCost: sum('materialCost'), wastage: sum('wastage'), expenseTotal: sum('expenseTotal'),
    gross: sum('gross'), net: sum('net'), expenses, byRecipe: rows.filter((r) => r.byRecipe).length,
  };
  return { locations: all, rows, categories, totals };
}

/** One place's P&L figures (pure maths, tested). */
export function pnlRow(l: Pick<ExpenseLocation, 'key' | 'type' | 'name'>, v: {
  sales: number; franchiseIncome: number; recipeCost: number; actualUse: number; dispatchCost: number; wastage: number; expenses: Record<string, number>;
}): PnlRow {
  const byRecipe = l.type === 'outlet' && v.actualUse === 0 && v.recipeCost > 0;
  const materialCost = r2((byRecipe ? v.recipeCost : v.actualUse) + v.dispatchCost);
  const income = r2(v.sales + v.franchiseIncome);
  const expenseTotal = r2(Object.values(v.expenses).reduce((a, b) => a + b, 0));
  const gross = r2(income - materialCost - v.wastage);
  return { key: l.key, type: l.type, name: l.name, ...v, income, materialCost, byRecipe, expenseTotal, gross, net: r2(gross - expenseTotal) };
}

/** Dashboard figures: approved this month (GST included) and waiting for approval, inside the person's scope. */
export async function expenseSummary(tx: Tx, ctx: TenantContext) {
  const [s] = await tx<{ month: string; pending: number }[]>`
    SELECT coalesce(sum(e.amount) FILTER (WHERE e.status = 'approved' AND e.expense_date >= date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata'))::date), 0) AS month,
           count(*) FILTER (WHERE e.status = 'pending')::int AS pending
    FROM expenses e WHERE ${expenseScope(tx, ctx)}`;
  return { month: Number(s.month), pending: s.pending };
}
