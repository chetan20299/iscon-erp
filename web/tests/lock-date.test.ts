// Phase 7 follow-ups: lock date enforced by the database (0017), backdated risk rule with a lock date,
// custom expense categories, and the maker is told when an expense is decided. All rolled back.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type Tx } from '../src/lib/db';
import { DATE_LOCKED_MESSAGE } from '../src/lib/errors';
import { decideExpense, recordExpense, saveCategory } from '../src/lib/expenses';
import { runAction } from '../src/lib/forms';
import { visibleTo } from '../src/lib/notifications';
import { ALL_PERMISSIONS } from '../src/lib/permissions';
import { runRiskChecks } from '../src/lib/risk';
import { istToday, postSale } from '../src/lib/sales';
import type { TenantContext } from '../src/lib/session';
import { closeAll, owner } from './helpers';

let ho: TenantContext, accounts: TenantContext, om: TenantContext, chai: TenantContext;
let cgRoad: string, gas: string, panipuri: string;
const today = istToday();
const daysAgo = (n: number) => { const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };

async function ctxFor(email: string): Promise<TenantContext> {
  const [m] = await owner`
    SELECT m.tenant_id, u.id AS user_id, r.code, r.permissions, m.outlet_ids, m.warehouse_ids
    FROM users u JOIN memberships m ON m.user_id = u.id JOIN roles r ON r.id = m.role_id WHERE u.email = ${email}`;
  return {
    tenantId: m.tenant_id, userId: m.user_id, user: { id: m.user_id, email, fullName: email, isPlatformAdmin: false, mustChangePassword: false, language: 'en' },
    tenant: { name: '', status: 'active', isDemo: true }, role: { id: '', name: m.code, code: m.code }, membershipStatus: 'active',
    permissions: m.code === 'brand_admin' ? [...ALL_PERMISSIONS] : m.permissions,
    scope: { brandId: null, outletIds: m.outlet_ids, warehouseIds: m.warehouse_ids }, subscription: null,
  } as TenantContext;
}

beforeAll(async () => {
  [ho, accounts, om, chai] = await Promise.all(['owner@iscon.local', 'accounts@iscon.local', 'outlet1@iscon.local', 'owner@chai.local'].map(ctxFor));
  const t = ho.tenantId;
  [{ id: cgRoad }] = await owner`SELECT id FROM outlets WHERE tenant_id = ${t} AND name = 'CG Road Cart'`;
  [{ id: gas }] = await owner`SELECT id FROM expense_categories WHERE tenant_id = ${t} AND name = 'Gas / LPG'`;
  [{ id: panipuri }] = await owner`SELECT id FROM products WHERE tenant_id = ${t} AND name = 'Panipuri (6 pcs)'`;
});
afterAll(closeAll);

const ROLLBACK = new Error('rollback');
const inTenant = (ctx: { tenantId: string; userId: string }, fn: (tx: Tx) => Promise<unknown>) =>
  withTenant(ctx, async (tx) => { await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
const fails = (tx: Tx, fn: (sp: Tx) => Promise<unknown>) => tx.savepoint((sp) => fn(sp as Tx));
const lock = (tx: Tx, d: string | null) => tx`UPDATE tenants SET lock_date = ${d} WHERE id = current_tenant_id()`;
const sale = (tx: Tx, date: string) => postSale(tx, { tenantId: ho.tenantId, userId: ho.userId },
  { key: randomUUID(), outletId: cgRoad, businessDate: date, source: 'manual', lines: [{ productId: panipuri, qty: 2 }], pay: { cash: 80 } });
const exp = (tx: Tx, ctx: TenantContext, date: string) => recordExpense(tx, ctx, {
  key: randomUUID(), location: `outlet:${cgRoad}`, categoryId: gas, date, amount: 950, gst: 0, method: 'cash', paidTo: `Lock test ${randomUUID().slice(0, 6)}` });

describe('lock date (database-enforced)', () => {
  it('refuses sales, expenses and stock dated on or before the lock date, and reversing them', async () => {
    await inTenant(ho, async (tx) => {
      const old = await sale(tx, daysAgo(10));
      const pending = await exp(tx, om, daysAgo(10));
      const rejectMe = await exp(tx, om, daysAgo(9));
      const [mv] = await tx<{ id: string }[]>`INSERT INTO stock_movements (tenant_id, number, movement_type, to_type, to_id, idempotency_key, created_by, created_at)
        VALUES (current_tenant_id(), ${'T-' + randomUUID().slice(0, 8)}, 'stock_in', 'outlet', ${cgRoad}, ${randomUUID()}, ${ho.userId}, now() - interval '10 days') RETURNING id`;
      await lock(tx, daysAgo(5));

      await expect(fails(tx, (sp) => sale(sp, daysAgo(5)))).rejects.toThrow('DATE_LOCKED');      // on the lock date
      await expect(fails(tx, (sp) => exp(sp, om, daysAgo(6)))).rejects.toThrow('DATE_LOCKED');
      await expect(fails(tx, (sp) => sp`UPDATE sales_entries SET status = 'reversed', status_note = 'x', status_by = ${ho.userId}, status_at = now() WHERE id = ${old.id}`))
        .rejects.toThrow('DATE_LOCKED');
      await expect(fails(tx, (sp) => decideExpense(sp, accounts, pending.id, 'approved'))).rejects.toThrow('DATE_LOCKED');
      await expect(fails(tx, (sp) => sp`INSERT INTO stock_movements (tenant_id, number, movement_type, to_type, to_id, reverses_movement_id, idempotency_key, created_by)
        VALUES (current_tenant_id(), ${'T-' + randomUUID().slice(0, 8)}, 'reversal', 'outlet', ${cgRoad}, ${mv.id}, ${randomUUID()}, ${ho.userId})`)).rejects.toThrow('DATE_LOCKED');

      await decideExpense(tx, accounts, rejectMe.id, 'rejected', 'not ours'); // rejecting pending is allowed
      expect((await sale(tx, daysAgo(4))).id).toBeTruthy();                   // the day after is open
      await lock(tx, null);
      expect((await sale(tx, daysAgo(10))).id).toBeTruthy();                  // no lock = no limit
    });
  });

  it('forms show a plain message', async () => {
    const r = await runAction(new FormData(), async () => withTenant(ho, async (tx) => { await lock(tx, daysAgo(5)); await sale(tx, daysAgo(6)); return undefined; }));
    expect(r?.error).toBe(DATE_LOCKED_MESSAGE);
    const [t] = await owner`SELECT lock_date FROM tenants WHERE id = ${ho.tenantId}`;
    expect(t.lock_date).toBeNull(); // rolled back with the failed action
  });

  it('one business cannot change another business’s lock date', async () => {
    await inTenant(chai, async (tx) => {
      const r = await tx`UPDATE tenants SET lock_date = ${today} WHERE id = ${ho.tenantId} RETURNING id`;
      expect(r).toHaveLength(0);
    });
  });
});

describe('backdated risk rule', () => {
  it('uses the lock date when set, the day limit otherwise', async () => {
    await inTenant(ho, async (tx) => {
      const lockedDay = await sale(tx, daysAgo(10)); // made today for a day that is now locked
      const late = await sale(tx, daysAgo(4));       // 4 days late, but after the lock date
      await lock(tx, daysAgo(5));
      await runRiskChecks(tx, today);
      const subjects = (await tx<{ s: string }[]>`SELECT subject_key AS s FROM risk_alerts WHERE rule_code = 'backdated_entry'`).map((r) => r.s);
      expect(subjects).toContain(`sales_entry:${lockedDay.id}`);
      expect(subjects).not.toContain(`sales_entry:${late.id}`);
    });
    await inTenant(ho, async (tx) => {
      const late = await sale(tx, daysAgo(4)); // no lock: more than 3 days late
      await runRiskChecks(tx, today);
      expect(await tx`SELECT 1 FROM risk_alerts WHERE rule_code = 'backdated_entry' AND subject_key = ${'sales_entry:' + late.id}`).toHaveLength(1);
    });
  });
});

describe('expense categories and maker notifications', () => {
  it('head office adds, renames and turns off; outlet staff cannot; nothing is deleted', async () => {
    await inTenant(ho, async (tx) => {
      const id = await saveCategory(tx, ho, { name: 'Cleaning test' });
      await expect(fails(tx, (sp) => saveCategory(sp, ho, { name: 'cleaning TEST' }))).rejects.toThrow(/already exists/);
      await saveCategory(tx, ho, { id, name: 'Cleaning supplies' });
      await saveCategory(tx, ho, { id, status: 'archived' });
      const [c] = await tx`SELECT name, status FROM expense_categories WHERE id = ${id}`;
      expect(c).toEqual({ name: 'Cleaning supplies', status: 'archived' });
      await expect(fails(tx, (sp) => saveCategory(sp, om, { name: 'Outlet cat' }))).rejects.toThrow(/Only Head Office/);
      await expect(fails(tx, (sp) => sp`DELETE FROM expense_categories WHERE id = ${id}`)).rejects.toThrow(/permission denied/);
    });
  });

  it('the maker (only) sees that the expense was approved', async () => {
    await inTenant(ho, async (tx) => {
      const e = await exp(tx, om, today);
      await decideExpense(tx, accounts, e.id, 'approved');
      const seen = (ctx: TenantContext) => tx`SELECT n.title FROM notifications n WHERE n.link = ${'/expenses/' + e.id} AND n.kind = 'expense_approved' AND ${visibleTo(tx, ctx)}`;
      const [n] = await seen(om);
      expect(n.title).toMatch(/was approved/);
      expect(await seen(accounts)).toHaveLength(0);
    });
  });
});
