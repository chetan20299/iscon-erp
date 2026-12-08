// Phase 7 expenses and P&L: maker ≠ checker, auto-approve limit, duplicate check, reversal needs a note, no delete,
// outlet scope, recurring idempotency, P&L maths on known data, tenant isolation.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type Tx } from '../src/lib/db';
import { UserError } from '../src/lib/errors';
import { DuplicateExpense, computePnl, decideExpense, expenseLocations, expenseScope, pnlRow, recordExpense, type ExpenseInput } from '../src/lib/expenses';
import { ALL_PERMISSIONS } from '../src/lib/permissions';
import { istToday } from '../src/lib/sales';
import type { TenantContext } from '../src/lib/session';
import { closeAll, demoIds, owner } from './helpers';

let ids: Awaited<ReturnType<typeof demoIds>>;
let ho: TenantContext, accounts: TenantContext, om: TenantContext, fo: TenantContext, chai: TenantContext;
let cgRoad: string, bopal: string, rent: string, gas: string;

async function ctxFor(email: string): Promise<TenantContext> {
  const [m] = await owner`
    SELECT m.tenant_id, u.id AS user_id, r.code, r.permissions, m.outlet_ids, m.warehouse_ids
    FROM users u JOIN memberships m ON m.user_id = u.id JOIN roles r ON r.id = m.role_id WHERE u.email = ${email}`;
  return {
    tenantId: m.tenant_id, userId: m.user_id, user: { id: m.user_id, email, fullName: email, isPlatformAdmin: false, mustChangePassword: false, language: 'en' },
    tenant: { name: '', status: 'active', isDemo: true }, role: { id: '', name: m.code, code: m.code }, membershipStatus: 'active',
    permissions: m.code === 'brand_admin' ? [...ALL_PERMISSIONS] : m.permissions,
    scope: { brandId: null, outletIds: m.outlet_ids, warehouseIds: m.warehouse_ids }, subscription: null,
  };
}

beforeAll(async () => {
  ids = await demoIds();
  [ho, accounts, om, fo, chai] = await Promise.all(['owner@iscon.local', 'accounts@iscon.local', 'outlet1@iscon.local', 'franchise2@iscon.local', 'owner@chai.local'].map(ctxFor));
  const t = ids.iscon.tenantId;
  [{ id: cgRoad }] = await owner`SELECT id FROM outlets WHERE tenant_id = ${t} AND name = 'CG Road Cart'`;
  [{ id: bopal }] = await owner`SELECT id FROM outlets WHERE tenant_id = ${t} AND name = 'Bopal Cart'`;
  [{ id: rent }] = await owner`SELECT id FROM expense_categories WHERE tenant_id = ${t} AND name = 'Rent'`;
  [{ id: gas }] = await owner`SELECT id FROM expense_categories WHERE tenant_id = ${t} AND name = 'Gas / LPG'`;
});
afterAll(closeAll);

const ROLLBACK = new Error('rollback');
const inTenant = (ctx: { tenantId: string; userId: string }, fn: (tx: Tx) => Promise<unknown>) =>
  withTenant(ctx, async (tx) => { await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
const fails = (tx: Tx, fn: (sp: Tx) => Promise<unknown>) => tx.savepoint((sp) => fn(sp as Tx));
/** Each call is a different expense unless overridden (random paid-to avoids the duplicate check). */
const exp = (tx: Tx, ctx: TenantContext, over: Partial<ExpenseInput> = {}) => recordExpense(tx, ctx, {
  key: randomUUID(), location: `outlet:${cgRoad}`, categoryId: gas, date: istToday(), amount: 950, gst: 45, method: 'cash',
  paidTo: `Gas agency ${randomUUID().slice(0, 6)}`, ...over });

describe('Phase 7 expenses', () => {
  it('maker ≠ checker: the person who recorded it can never approve it', async () => {
    await inTenant(ho, async (tx) => {
      const a = await exp(tx, accounts);
      expect(a.status).toBe('pending');
      await expect(fails(tx, (sp) => decideExpense(sp, accounts, a.id, 'approved'))).rejects.toThrow(/Someone else/);
      await expect(fails(tx, (sp) => decideExpense(sp, om, a.id, 'approved'))).rejects.toThrow(/cannot approve/); // no expenses.approve
      // The database refuses it too.
      await expect(fails(tx, (sp) => sp`UPDATE expenses SET status = 'approved', decided_by = created_by, decided_at = now() WHERE id = ${a.id}`)).rejects.toThrow(/expenses_check/);
      await decideExpense(tx, ho, a.id, 'approved');
      const [r] = await tx`SELECT status, decided_by FROM expenses WHERE id = ${a.id}`;
      expect(r).toEqual({ status: 'approved', decided_by: ho.userId });
      await expect(fails(tx, (sp) => decideExpense(sp, ho, a.id, 'rejected', 'late'))).rejects.toThrow(/already been decided/);
    });
  });

  it('below the approval limit an expense is approved automatically; at or above it waits', async () => {
    await inTenant(ho, async (tx) => {
      await tx`UPDATE expense_settings SET auto_approve_below = 500 WHERE tenant_id = current_tenant_id()`;
      const small = await exp(tx, om, { amount: 300, gst: 0 });
      const big = await exp(tx, om, { amount: 500, gst: 0 });
      expect([small.status, big.status]).toEqual(['approved', 'pending']);
      const [r] = await tx`SELECT decided_by, decision_note FROM expenses WHERE id = ${small.id}`;
      expect(r.decided_by).toBeNull();
      expect(r.decision_note).toMatch(/automatically/);
      // Saving a big one straight as approved is refused by the database.
      await expect(fails(tx, (sp) => sp`INSERT INTO expenses (tenant_id, number, location_type, category_id, expense_date, amount, payment_method, paid_to, status, idempotency_key, created_by)
        VALUES (current_tenant_id(), 'EXP-T1', 'head_office', ${gas}, current_date, 5000, 'cash', 'x', 'approved', gen_random_uuid(), ${om.userId})`)).rejects.toThrow(/EXPENSE_NEEDS_APPROVAL/);
    });
  });

  it('same place + amount + date + paid-to needs a confirmation; a rejected one does not count', async () => {
    await inTenant(ho, async (tx) => {
      const a = await exp(tx, om, { paidTo: 'Shree Gas' });
      await expect(fails(tx, (sp) => exp(sp, om, { paidTo: ' shree gas ' }))).rejects.toThrow(DuplicateExpense);
      const b = await exp(tx, om, { paidTo: 'Shree Gas', confirmDuplicate: true });
      expect(b.id).not.toBe(a.id);
      await decideExpense(tx, ho, a.id, 'rejected', 'entered twice');
      await decideExpense(tx, ho, b.id, 'rejected', 'entered twice');
      await exp(tx, om, { paidTo: 'Shree Gas' }); // both earlier ones rejected → no warning
      // Same key twice = one expense (double tap).
      const key = randomUUID();
      const c = await exp(tx, om, { key }), d = await exp(tx, om, { key });
      expect(d).toMatchObject({ id: c.id, replay: true });
    });
  });

  it('reversal needs a note, only for approved expenses, and is final', async () => {
    await inTenant(ho, async (tx) => {
      const a = await exp(tx, om);
      await expect(fails(tx, (sp) => decideExpense(sp, ho, a.id, 'reversed', 'x'))).rejects.toThrow(/Only an approved/);
      await expect(fails(tx, (sp) => decideExpense(sp, ho, a.id, 'rejected'))).rejects.toThrow(/why/);
      await decideExpense(tx, ho, a.id, 'approved');
      await expect(fails(tx, (sp) => decideExpense(sp, accounts, a.id, 'reversed', '  '))).rejects.toThrow(/Write why/);
      await expect(fails(tx, (sp) => sp`UPDATE expenses SET status = 'reversed', reversed_by = ${ho.userId} WHERE id = ${a.id}`)).rejects.toThrow(/expenses_check/);
      await decideExpense(tx, accounts, a.id, 'reversed', 'wrong outlet');
      await expect(fails(tx, (sp) => sp`UPDATE expenses SET status = 'approved', decided_by = ${ho.userId} WHERE id = ${a.id}`)).rejects.toThrow(/EXPENSE_STATUS_CHANGE/);
    });
  });

  it('is insert-only for the app: no delete, no change to amounts, a bill photo once attached stays', async () => {
    await inTenant(ho, async (tx) => {
      const a = await exp(tx, om);
      await expect(fails(tx, (sp) => sp`DELETE FROM expenses WHERE id = ${a.id}`)).rejects.toThrow(/permission denied/);
      await expect(fails(tx, (sp) => sp`UPDATE expenses SET amount = 1 WHERE id = ${a.id}`)).rejects.toThrow(/permission denied/);
      await expect(fails(tx, (sp) => sp`DELETE FROM budgets`)).rejects.toThrow(/permission denied/);
      await expect(fails(tx, (sp) => sp`DELETE FROM recurring_expenses`)).rejects.toThrow(/permission denied/);
      await expect(fails(tx, (sp) => sp`DELETE FROM expense_categories`)).rejects.toThrow(/permission denied/);
      await expect(fails(tx, (sp) => sp`UPDATE recurring_expenses SET amount = 1`)).rejects.toThrow(/permission denied/);
      const [{ count }] = await tx`SELECT count(*)::int FROM audit_logs WHERE entity = 'expenses' AND entity_id = ${a.id}`;
      expect(count).toBe(1);
    });
  });

  it('outlet staff and franchise owners work only on their own outlets; head office sees everything', async () => {
    await inTenant(ho, async (tx) => {
      const omLocs = await expenseLocations(tx, om);
      expect(omLocs.map((l) => l.key)).toEqual([`outlet:${cgRoad}`]);
      expect((await expenseLocations(tx, ho)).some((l) => l.key === 'head_office')).toBe(true);
      await expect(fails(tx, (sp) => exp(sp, om, { location: `outlet:${bopal}` }))).rejects.toThrow(UserError);
      await expect(fails(tx, (sp) => exp(sp, om, { location: 'head_office' }))).rejects.toThrow(UserError);
      const mine = await exp(tx, fo, { location: `outlet:${bopal}` });
      const office = await exp(tx, accounts, { location: 'head_office' });
      const sees = async (ctx: TenantContext) => (await tx`SELECT e.id FROM expenses e WHERE e.id IN (${mine.id}, ${office.id}) AND ${expenseScope(tx, ctx)}`).map((r) => r.id).sort();
      expect(await sees(om)).toEqual([]);
      expect(await sees(fo)).toEqual([mine.id]);
      expect(await sees(ho)).toEqual([mine.id, office.id].sort());
      // A franchise owner's P&L holds only their outlets: no warehouse, no head office.
      const p = await computePnl(tx, fo, { from: istToday(), to: istToday() });
      expect(p.locations.every((l) => l.type === 'outlet')).toBe(true);
    });
  });

  it('a recurring template makes one pending expense per month however often the job runs', async () => {
    const t = ids.iscon.tenantId;
    await owner.begin(async (tx) => {
      await tx`SELECT set_config('app.tenant_id', ${t}, true)`;
      await tx`UPDATE recurring_expenses SET status = 'stopped' WHERE tenant_id = ${t}`; // only this test's template counts (rolled back)
      const [r] = await tx`INSERT INTO recurring_expenses (tenant_id, name, location_type, outlet_id, category_id, amount, payment_method, paid_to, day_of_month, starts_on)
        VALUES (${t}, 'Test rent', 'outlet', ${cgRoad}, ${rent}, 15000, 'bank_transfer', 'Landlord', 5, '2030-01-01') RETURNING id`;
      const run = async (d: string) => (await tx`SELECT generate_recurring_expenses(${d}::date, ${t}::uuid) AS n`)[0].n;
      expect(await run('2030-01-04')).toBe(0); // day 5 not reached
      expect(await run('2030-01-05')).toBe(1);
      expect(await run('2030-01-05')).toBe(0);
      expect(await run('2030-01-28')).toBe(0);
      expect(await run('2030-02-10')).toBe(1);
      const rows = await tx`SELECT period, status, expense_date::text, created_by FROM expenses WHERE recurring_id = ${r.id} ORDER BY period`;
      expect(rows).toEqual([
        { period: '2030-01', status: 'pending', expense_date: '2030-01-05', created_by: null },
        { period: '2030-02', status: 'pending', expense_date: '2030-02-05', created_by: null },
      ]);
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
  });

  it('P&L: income before GST, material by recipe when no stock use, expenses before GST', async () => {
    await inTenant(ho, async (tx) => {
      // January 2020: no other data exists in this window.
      const [e] = await tx`INSERT INTO sales_entries (tenant_id, number, outlet_id, business_date, source, gross, net, tax, cash, idempotency_key, created_by)
        VALUES (current_tenant_id(), 'SAL-T1', ${cgRoad}, '2020-01-10', 'manual', 10500, 10500, 500, 10500, gen_random_uuid(), ${ho.userId}) RETURNING id`;
      const [{ id: potato }] = await tx`SELECT id FROM products WHERE name = 'Potato'`;
      await tx`INSERT INTO sales_consumption (tenant_id, entry_id, product_id, qty, unit_cost) VALUES (current_tenant_id(), ${e.id}, ${potato}, 100, 30)`; // ₹3,000
      const add = async (loc: string, cat: string, amount: number, gst: number) => {
        const [x] = await tx`INSERT INTO expenses (tenant_id, number, location_type, outlet_id, category_id, expense_date, amount, gst_amount, payment_method, paid_to, idempotency_key, created_by)
          VALUES (current_tenant_id(), ${'EXP-T' + randomUUID().slice(0, 6)}, ${loc}, ${loc === 'outlet' ? cgRoad : null}, ${cat}, '2020-01-15', ${amount}, ${gst}, 'cash', 'x', gen_random_uuid(), ${accounts.userId}) RETURNING id`;
        return x.id as string;
      };
      await decideExpense(tx, ho, await add('outlet', rent, 5000, 0), 'approved');
      await decideExpense(tx, ho, await add('outlet', gas, 1180, 180), 'approved'); // ₹1,000 before GST
      await add('outlet', gas, 999, 0); // pending: not counted
      await decideExpense(tx, ho, await add('head_office', rent, 2000, 0), 'approved');

      const one = await computePnl(tx, ho, { from: '2020-01-01', to: '2020-01-31', location: `outlet:${cgRoad}` });
      expect(one.rows).toHaveLength(1);
      expect(one.rows[0]).toMatchObject({ sales: 10000, income: 10000, recipeCost: 3000, materialCost: 3000, byRecipe: true, wastage: 0,
        expenses: { Rent: 5000, 'Gas / LPG': 1000 }, expenseTotal: 6000, gross: 7000, net: 1000 });
      const all = await computePnl(tx, ho, { from: '2020-01-01', to: '2020-01-31' });
      expect(all.totals).toMatchObject({ income: 10000, materialCost: 3000, gross: 7000, expenseTotal: 8000, net: -1000 });
      expect(all.totals.expenses).toEqual({ 'Gas / LPG': 1000, Rent: 7000 });
    });
  });

  it('P&L row maths: actual stock use wins over recipe; a warehouse earns franchise income against dispatch cost', () => {
    const out = pnlRow({ key: 'o', type: 'outlet', name: 'O' }, { sales: 1000, franchiseIncome: 0, recipeCost: 300, actualUse: 350, dispatchCost: 0, wastage: 20, expenses: { Rent: 100 } });
    expect(out).toMatchObject({ materialCost: 350, byRecipe: false, gross: 630, net: 530 });
    const wh = pnlRow({ key: 'w', type: 'warehouse', name: 'W' }, { sales: 0, franchiseIncome: 5000, recipeCost: 0, actualUse: 100, dispatchCost: 4000, wastage: 50, expenses: {} });
    expect(wh).toMatchObject({ income: 5000, materialCost: 4100, gross: 850, net: 850 });
  });

  it('shows one business nothing of another', async () => {
    await inTenant(chai, async (tx) => {
      const [r] = await tx`SELECT (SELECT count(*) FROM expenses)::int AS e, (SELECT count(*) FROM recurring_expenses)::int AS r,
        (SELECT count(*) FROM budgets)::int AS b, (SELECT count(*) FROM expense_categories WHERE id = ${rent})::int AS c,
        (SELECT count(*) FROM expense_categories)::int AS own`;
      expect(r).toEqual({ e: 0, r: 0, b: 0, c: 0, own: 9 });
      await expect(fails(tx, (sp) => exp(sp, chai, { location: 'head_office' }))).rejects.toThrow(/category/); // Iscon's category is invisible here
    });
  });
});
