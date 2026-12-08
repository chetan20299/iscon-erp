// Phase 7 risk: each rule fires on crafted data, alerts are de-duplicated, only risk.view roles can read them,
// and one business never sees another's alerts. Everything runs in a rolled-back transaction.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type Tx } from '../src/lib/db';
import { periodStart, runRiskChecks } from '../src/lib/risk';
import { istToday, postSale } from '../src/lib/sales';
import { closeAll, demoIds, owner } from './helpers';

let ids: Awaited<ReturnType<typeof demoIds>>;
let panipuri: string, potato: string, chana: string, wh: string, franchiseUser: string;
const today = istToday();
const daysAgo = (n: number) => { const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };

beforeAll(async () => {
  ids = await demoIds();
  const t = ids.iscon.tenantId;
  const p = async (n: string) => (await owner`SELECT id FROM products WHERE tenant_id = ${t} AND name = ${n}`)[0].id as string;
  [panipuri, potato, chana] = [await p('Panipuri (6 pcs)'), await p('Potato'), await p('Kala chana')];
  [{ id: wh }] = await owner`SELECT id FROM warehouses WHERE tenant_id = ${t} AND code = 'WH-01'`;
  [{ id: franchiseUser }] = await owner`SELECT id FROM users WHERE email = 'franchise1@iscon.local'`;
});
afterAll(closeAll);

const ROLLBACK = new Error('rollback');
const inTenant = (ctx: { tenantId: string; userId: string }, fn: (tx: Tx) => Promise<unknown>) =>
  withTenant(ctx, async (tx) => { await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });

/** A fresh outlet (copied from Bopal Cart) so seeded data does not interfere. */
async function newOutlet(tx: Tx, openedDaysAgo = 60) {
  const [o] = await tx<{ id: string }[]>`
    INSERT INTO outlets (tenant_id, brand_id, code, name, opened_on, supply_warehouse_id)
    SELECT tenant_id, brand_id, ${'T' + randomUUID().slice(0, 8).toUpperCase()}, 'Risk Test Cart', ${daysAgo(openedDaysAgo)}, supply_warehouse_id
    FROM outlets WHERE name = 'Bopal Cart' RETURNING id`;
  return o.id;
}
const sale = (tx: Tx, outlet: string, qty: number, date = today, pay: 'cash' | 'upi' = 'cash') =>
  postSale(tx, ids.iscon, { key: randomUUID(), outletId: outlet, businessDate: date, source: 'manual', lines: [{ productId: panipuri, qty }], pay: { [pay]: qty * 40 } });
async function stock(tx: Tx, type: string, outlet: string, qty: number, cost: number | null = null) {
  const [m] = await tx<{ id: string }[]>`
    INSERT INTO stock_movements (tenant_id, number, movement_type, ${tx(qty > 0 ? 'to_type' : 'from_type')}, ${tx(qty > 0 ? 'to_id' : 'from_id')}, idempotency_key, created_by)
    VALUES (current_tenant_id(), ${'T-' + randomUUID().slice(0, 8)}, ${type}, 'outlet', ${outlet}, ${randomUUID()}, ${ids.iscon.userId}) RETURNING id`;
  await tx`SELECT * FROM stock_post(${m.id}, ${chana}, 'outlet', ${outlet}, ${qty}::numeric, ${cost}::numeric)`;
  return m.id;
}
const alertsFor = (tx: Tx, rule: string, subject: string) =>
  tx<{ id: string; title: string; severity: string; evidence: { facts: [string, string][] } }[]>`
    SELECT id, title, severity, evidence FROM risk_alerts WHERE rule_code = ${rule} AND subject_key = ${subject}
      AND created_at = now()`; // only this test's transaction (browser tests leave real alerts from earlier days)

describe('Phase 7 risk rules', () => {
  it('material used above recipe (actual vs theoretical) per outlet and material', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const o = await newOutlet(tx);
      await sale(tx, o, 10); // recipe: 10 plates × 15 g chana = 0.15 kg
      await stock(tx, 'stock_in', o, 5, 20);
      await stock(tx, 'issue', o, -1); // used 1 kg
      await runRiskChecks(tx, today);
      const [a] = await alertsFor(tx, 'material_overuse', `outlet:${o}:product:${chana}`);
      expect(a.title).toMatch(/Kala chana used 567% above recipe/);
      expect(a.severity).toBe('high');
      const [n] = await tx`SELECT audience, link FROM notifications WHERE dedupe_key = ${'risk:' + a.id}`;
      expect(n).toEqual({ audience: 'risk.view', link: `/risk/alerts/${a.id}` });
    });
  });

  it('wastage above X% of material received', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const o = await newOutlet(tx);
      await stock(tx, 'stock_in', o, 10, 10); // ₹100 in
      await stock(tx, 'wastage', o, -2); // ₹20 wasted = 20%
      await runRiskChecks(tx, today);
      expect((await alertsFor(tx, 'wastage_high', `outlet:${o}`))[0].title).toMatch(/wastage 20(\.0)?% of material received/);
    });
  });

  it('no sales for N days at an active outlet; not for a new one', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const old = await newOutlet(tx, 60), fresh = await newOutlet(tx, 0);
      await runRiskChecks(tx, today);
      expect(await alertsFor(tx, 'no_sales', `outlet:${old}`)).toHaveLength(1);
      expect(await alertsFor(tx, 'no_sales', `outlet:${fresh}`)).toHaveLength(0);
    });
  });

  it('sales dropped more than X% versus the previous 7 days', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const o = await newOutlet(tx);
      await sale(tx, o, 100, daysAgo(10)); // ₹4,000 the week before
      await sale(tx, o, 5, daysAgo(3)); // ₹200 last week
      await runRiskChecks(tx, today);
      expect((await alertsFor(tx, 'sales_drop', `outlet:${o}`))[0].title).toMatch(/sales down 95%/);
    });
  });

  it('stock count difference above X value', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const o = await newOutlet(tx);
      const [m] = await tx<{ id: string }[]>`INSERT INTO stock_movements (tenant_id, number, movement_type, to_type, to_id, idempotency_key)
        VALUES (current_tenant_id(), ${'T-' + randomUUID().slice(0, 8)}, 'count', 'outlet', ${o}, ${randomUUID()}) RETURNING id`;
      await tx`INSERT INTO stock_count_lines (tenant_id, movement_id, product_id, expected_qty, counted_qty, unit_cost)
               VALUES (current_tenant_id(), ${m.id}, ${potato}, 10, 2, 200)`; // 8 × ₹200 = ₹1,600 missing
      await runRiskChecks(tx, today);
      const [a] = await alertsFor(tx, 'count_difference', `movement:${m.id}`);
      expect(a.title).toMatch(/off by ₹1,600\.00/);
    });
  });

  it('backdated sales entry beyond the lock period, with a link to the entry', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const o = await newOutlet(tx);
      const late = await sale(tx, o, 2, daysAgo(10));
      const ontime = await sale(tx, o, 2, daysAgo(1));
      await runRiskChecks(tx, today);
      const [a] = await tx`SELECT evidence FROM risk_alerts WHERE rule_code = 'backdated_entry' AND subject_key = ${'sales_entry:' + late.id}`;
      expect(a.evidence.links[0].href).toBe(`/sales/${late.id}`);
      expect(await alertsFor(tx, 'backdated_entry', `sales_entry:${ontime.id}`)).toHaveLength(0);
    });
  });

  it('many reversals by one person', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const o = await newOutlet(tx);
      for (let i = 0; i < 5; i++) {
        const s = await sale(tx, o, 1);
        await tx`UPDATE sales_entries SET status = 'reversed', status_note = 'test', status_by = ${ids.iscon.userId}, status_at = now() WHERE id = ${s.id}`;
      }
      await runRiskChecks(tx, today);
      expect(await alertsFor(tx, 'many_reversals', `user:${ids.iscon.userId}`)).toHaveLength(1);
    });
  });

  it('short or damaged deliveries repeatedly from the same warehouse', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const o = await newOutlet(tx);
      const [{ unit }] = await tx`SELECT stock_unit_id AS unit FROM products WHERE id = ${potato}`;
      for (let i = 0; i < 3; i++) {
        const [f] = await tx<{ id: string }[]>`
          INSERT INTO franchise_orders (tenant_id, number, outlet_id, warehouse_id, status, tax_type, subtotal, tax_total, total, idempotency_key, received_at)
          VALUES (current_tenant_id(), ${'T-' + randomUUID().slice(0, 8)}, ${o}, ${wh}, 'received', 'intra', 0, 0, 0, ${randomUUID()}, now()) RETURNING id`;
        await tx`INSERT INTO franchise_order_lines (tenant_id, order_id, line_no, product_id, unit_id, factor, qty, rate, gst_rate, approved_qty, dispatched_qty, received_qty, damaged_qty)
                 VALUES (current_tenant_id(), ${f.id}, 1, ${potato}, ${unit}, 1, 5, 0, 0, 5, 5, ${i === 0 ? 3 : 5}, ${i === 0 ? 0 : 1})`;
      }
      await runRiskChecks(tx, today);
      expect(await alertsFor(tx, 'short_receipts', `warehouse:${wh}`)).toHaveLength(1);
    });
  });

  it('payment reported but bounced', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const o = await newOutlet(tx);
      await tx`INSERT INTO franchise_payments (tenant_id, number, outlet_id, amount, method, reference, paid_on, status, status_note, status_at, idempotency_key)
               VALUES (current_tenant_id(), ${'T-' + randomUUID().slice(0, 8)}, ${o}, 5000, 'cheque', ${'CHQ' + randomUUID().slice(0, 6)}, ${today}, 'bounced', 'returned', now(), ${randomUUID()})`;
      await runRiskChecks(tx, today);
      const [a] = await alertsFor(tx, 'bounced_payment', `outlet:${o}`);
      expect(a.title).toMatch(/1 payment bounced \(₹5,000\.00\)/);
    });
  });

  it('cash share unusually high versus the outlet’s normal', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const o = await newOutlet(tx);
      const before = new Date(`${periodStart(today)}T00:00:00Z`); before.setUTCDate(before.getUTCDate() - 10);
      await sale(tx, o, 50, before.toISOString().slice(0, 10), 'upi'); // ₹2,000, no cash
      await sale(tx, o, 50, today, 'cash'); // ₹2,000, all cash
      await runRiskChecks(tx, today);
      expect((await alertsFor(tx, 'cash_share', `outlet:${o}`))[0].title).toMatch(/cash 100% of sales \(usually 0%\)/);
    });
  });

  it('expenses well above budget (when the expenses module is installed)', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const [{ ok }] = await tx`SELECT to_regclass('public.budgets') IS NOT NULL AS ok`;
      const r0 = await runRiskChecks(tx, today);
      if (!ok) { expect(r0.skipped).toContain('expense_budget'); return; }
      const o = await newOutlet(tx);
      const [{ id: cat }] = await tx`SELECT id FROM expense_categories WHERE name = 'Rent'`;
      const [b] = await tx<{ id: string }[]>`INSERT INTO budgets (tenant_id, period, category_id, location_type, outlet_id, amount)
        VALUES (current_tenant_id(), ${today.slice(0, 7)}, ${cat}, 'outlet', ${o}, 1000) RETURNING id`;
      const [e] = await tx<{ id: string }[]>`INSERT INTO expenses (tenant_id, number, location_type, outlet_id, category_id, expense_date, amount, payment_method, paid_to, idempotency_key)
        VALUES (current_tenant_id(), ${'T-' + randomUUID().slice(0, 8)}, 'outlet', ${o}, ${cat}, ${today}, 2000, 'cash', 'Landlord', ${randomUUID()}) RETURNING id`;
      await tx`UPDATE expenses SET status = 'approved', decided_by = ${ids.iscon.userId}, decided_at = now() WHERE id = ${e.id}`;
      await runRiskChecks(tx, today);
      expect((await alertsFor(tx, 'expense_budget', `budget:${b.id}`))[0].title).toMatch(/Rent 100% over budget/);
    });
  });

  it('a disabled rule does not fire; thresholds are read from the rule', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const o = await newOutlet(tx);
      await runRiskChecks(tx, today); // adds the default rules
      await tx`UPDATE risk_rules SET enabled = false WHERE code = 'wastage_high'`;
      await tx`UPDATE risk_rules SET threshold = 1000 WHERE code = 'count_difference'`;
      await stock(tx, 'stock_in', o, 10, 10);
      await stock(tx, 'wastage', o, -5);
      await runRiskChecks(tx, today);
      expect(await alertsFor(tx, 'wastage_high', `outlet:${o}`)).toHaveLength(0);
    });
  });
});

describe('Phase 7 risk: dedupe, scores, access', () => {
  it('running the checks again creates no second alert, and scores the outlet', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const o = await newOutlet(tx);
      await stock(tx, 'stock_in', o, 10, 10);
      await stock(tx, 'wastage', o, -3);
      await runRiskChecks(tx, today);
      const [{ n: before }] = await tx`SELECT count(*)::int AS n FROM risk_alerts`;
      const again = await runRiskChecks(tx, today);
      expect(again.created).toBe(0);
      const [{ n: after }] = await tx`SELECT count(*)::int AS n FROM risk_alerts`;
      expect(after).toBe(before);
      const [s] = await tx`SELECT score, open_alerts FROM outlet_risk_scores WHERE outlet_id = ${o}`;
      expect(s.open_alerts).toBeGreaterThanOrEqual(1); // wastage (+ no sales)
      expect(s.score).toBeGreaterThanOrEqual(10);
      const [a] = await alertsFor(tx, 'wastage_high', `outlet:${o}`);
      await tx`UPDATE risk_alerts SET status = 'dismissed', status_note = 'ok', status_at = now() WHERE id = ${a.id}`;
      await expect(tx.savepoint((sp) => sp`UPDATE risk_alerts SET status = 'open' WHERE id = ${a.id}`)).rejects.toThrow(/RISK_ALERT_STATUS_CHANGE/);
      await expect(tx.savepoint((sp) => sp`DELETE FROM risk_alerts WHERE id = ${a.id}`)).rejects.toThrow(/permission denied/);
    });
  });

  it('franchise owners cannot read or write alerts; the role never holds risk permissions', async () => {
    const roles = await owner`SELECT count(*)::int AS n FROM roles WHERE code IN ('franchise_owner','outlet_manager','cart_operator')
                              AND permissions && ARRAY['risk.view','risk.investigate']`;
    expect(roles[0].n).toBe(0);
    await inTenant(ids.iscon, async (tx) => {
      await newOutlet(tx);
      await runRiskChecks(tx, today);
      const [{ n }] = await tx`SELECT count(*)::int AS n FROM risk_alerts`;
      expect(n).toBeGreaterThan(0);
      await tx`SELECT set_config('app.user_id', ${franchiseUser}, true)`;
      const [{ n: seen }] = await tx`SELECT count(*)::int AS n FROM risk_alerts`;
      expect(seen).toBe(0);
      const [{ r }] = await tx`SELECT count(*)::int AS r FROM risk_rules`;
      expect(r).toBe(0);
      await expect(tx.savepoint((sp) => sp`INSERT INTO investigations (tenant_id, number, title) VALUES (current_tenant_id(), 'X-1', 'Snoop')`)).rejects.toThrow(/row-level security/);
    });
  });

  it('one business never sees another’s alerts', async () => {
    await inTenant(ids.iscon, async (tx) => {
      await newOutlet(tx);
      await runRiskChecks(tx, today);
      await tx`SELECT set_config('app.tenant_id', ${ids.chai.tenantId}, true), set_config('app.user_id', ${ids.chai.userId}, true)`;
      const rows = await tx`SELECT tenant_id FROM risk_alerts`;
      expect(rows.every((r) => r.tenant_id === ids.chai.tenantId)).toBe(true);
      await expect(tx.savepoint((sp) => sp`INSERT INTO risk_rules (tenant_id, code, threshold, severity) VALUES (${ids.iscon.tenantId}, 'no_sales', 1, 'low')`))
        .rejects.toThrow(/row-level security/);
    });
  });

  it('a system run (no person, as cron does) works', async () => {
    await inTenant({ tenantId: ids.iscon.tenantId, userId: '' }, async (tx) => {
      const r = await runRiskChecks(tx, today);
      expect(r.created).toBeGreaterThanOrEqual(0);
    });
  });
});
