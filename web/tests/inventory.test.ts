// Phase 3 database rules: stock_post() is the only way stock changes, and it never lets stock go negative.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type Tx } from '../src/lib/db';
import { closeAll, demoIds, owner } from './helpers';

let ids: Awaited<ReturnType<typeof demoIds>>;
let wh: string;
beforeAll(async () => {
  ids = await demoIds();
  [{ id: wh }] = await owner`SELECT id FROM warehouses WHERE tenant_id = ${ids.iscon.tenantId} AND code = 'WH-01'`;
});
afterAll(closeAll);

const ROLLBACK = new Error('rollback');
const inTenant = (ctx: { tenantId: string; userId: string }, fn: (tx: Tx) => Promise<unknown>) =>
  withTenant(ctx, async (tx) => { await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });

/** A fresh product (copied from Potato) so tests start from zero stock. */
async function newProduct(tx: Tx, batches = false) {
  const [p] = await tx<{ id: string }[]>`
    INSERT INTO products (tenant_id, brand_id, sku, name, product_type, category_id, stock_unit_id, purchase_unit_id, consumption_unit_id,
                          purchase_price, gst_rate, hsn_code, track_batches, track_expiry, created_by)
    SELECT tenant_id, brand_id, ${'T-' + randomUUID().slice(0, 8)}, 'Test item', product_type, category_id, stock_unit_id, stock_unit_id, stock_unit_id,
           10, gst_rate, hsn_code, ${batches}, ${batches}, created_by
    FROM products WHERE sku = 'RM-0002' RETURNING id`;
  return p.id;
}
async function movement(tx: Tx, type: string, opts: { key?: string; reverses?: string } = {}) {
  const [m] = await tx<{ id: string }[]>`
    INSERT INTO stock_movements (tenant_id, number, movement_type, to_type, to_id, idempotency_key, reverses_movement_id)
    VALUES (current_tenant_id(), ${'T-' + randomUUID().slice(0, 8)}, ${type}, 'warehouse', ${wh}, ${opts.key ?? randomUUID()}, ${opts.reverses ?? null})
    RETURNING id`;
  return m.id;
}
const post = (tx: Tx, mv: string, product: string, qty: number, cost: number | null = null, batch: string | null = null) =>
  tx<{ qty: string; unit_cost: string; balance_after: string; batch_id: string | null }[]>`
    SELECT * FROM stock_post(${mv}, ${product}, 'warehouse', ${wh}, ${qty}::numeric, ${cost}::numeric, ${batch}::uuid)`;
const balance = async (tx: Tx, product: string) =>
  (await tx<{ qty: string; avg_cost: string }[]>`SELECT qty, avg_cost FROM stock_balances WHERE product_id = ${product} AND location_id = ${wh}`)[0];

describe('Phase 3 inventory', () => {
  it('refuses to take out more than is in stock', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const p = await newProduct(tx);
      await post(tx, await movement(tx, 'stock_in'), p, 5, 10);
      await expect(tx.savepoint((sp) => post(sp as Tx, '00000000-0000-0000-0000-000000000000', p, -1))).rejects.toThrow();
      const out = await movement(tx, 'issue');
      await expect(tx.savepoint(async (sp) => post(sp as Tx, out, p, -6))).rejects.toThrow(/INSUFFICIENT_STOCK/);
      expect(Number((await balance(tx, p)).qty)).toBe(5);
    });
  });

  it('keeps a weighted average cost and values outflows at it', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const p = await newProduct(tx);
      const m = await movement(tx, 'stock_in');
      await post(tx, m, p, 10, 10);
      await post(tx, m, p, 10, 20);
      expect(Number((await balance(tx, p)).avg_cost)).toBeCloseTo(15);
      const [r] = await post(tx, await movement(tx, 'issue'), p, -4);
      expect(Number(r.unit_cost)).toBeCloseTo(15);
      expect(Number(r.balance_after)).toBe(16);
    });
  });

  it('takes the batch that expires first (FEFO)', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const p = await newProduct(tx, true);
      const [late] = await tx`INSERT INTO stock_batches (tenant_id, product_id, batch_no, expiry_date) VALUES (current_tenant_id(), ${p}, 'LATE', current_date + 20) RETURNING id`;
      const [soon] = await tx`INSERT INTO stock_batches (tenant_id, product_id, batch_no, expiry_date) VALUES (current_tenant_id(), ${p}, 'SOON', current_date + 2) RETURNING id`;
      const m = await movement(tx, 'stock_in');
      await post(tx, m, p, 5, 10, late.id);
      await post(tx, m, p, 3, 10, soon.id);
      const rows = await post(tx, await movement(tx, 'issue'), p, -4);
      expect(rows.map((r) => [r.batch_id, Number(r.qty)])).toEqual([[soon.id, -3], [late.id, -1]]);
      await expect(tx.savepoint((sp) => post(sp as Tx, m, p, 2))).rejects.toThrow(/BATCH_REQUIRED/);
    });
  });

  it('one idempotency key = one movement; a movement is reversed at most once', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const key = randomUUID();
      const m = await movement(tx, 'stock_in', { key });
      await expect(tx.savepoint((sp) => movement(sp as Tx, 'stock_in', { key }))).rejects.toThrow(/duplicate key/);
      await movement(tx, 'reversal', { reverses: m });
      await expect(tx.savepoint((sp) => movement(sp as Tx, 'reversal', { reverses: m }))).rejects.toThrow(/duplicate key/);
    });
  });

  it('the app cannot edit or delete stock history, or write balances directly', async () => {
    await expect(inTenant(ids.iscon, (tx) => tx`UPDATE stock_ledger SET qty = 1`)).rejects.toThrow(/permission denied/);
    await expect(inTenant(ids.iscon, (tx) => tx`DELETE FROM stock_ledger`)).rejects.toThrow(/permission denied/);
    await expect(inTenant(ids.iscon, (tx) => tx`DELETE FROM stock_movements`)).rejects.toThrow(/permission denied/);
    await expect(inTenant(ids.iscon, (tx) => tx`UPDATE stock_balances SET qty = 999`)).rejects.toThrow(/permission denied/);
    await expect(inTenant(ids.iscon, (tx) => tx`INSERT INTO stock_ledger (tenant_id) VALUES (current_tenant_id())`)).rejects.toThrow(/permission denied/);
  });

  it('lines can only be added while the movement is being created', async () => {
    const [old] = await owner`SELECT id FROM stock_movements WHERE tenant_id = ${ids.iscon.tenantId} LIMIT 1`;
    await inTenant(ids.iscon, async (tx) => {
      const p = await newProduct(tx);
      await expect(post(tx, old.id, p, 1, 10)).rejects.toThrow();
    });
  });

  it('stock tables are tenant-isolated and stock_post refuses another tenant\'s product', async () => {
    await withTenant(ids.chai, async (tx) => {
      for (const t of ['stock_movements', 'stock_ledger', 'stock_balances', 'stock_batches', 'stock_batch_balances', 'stock_count_lines']) {
        expect(await tx`SELECT 1 FROM ${tx(t)} WHERE tenant_id <> ${ids.chai.tenantId}`, t).toHaveLength(0);
      }
    });
    const [p] = await owner`SELECT id FROM products WHERE tenant_id = ${ids.iscon.tenantId} AND product_type = 'raw_material' LIMIT 1`;
    await expect(inTenant(ids.chai, async (tx) => {
      const [m] = await tx`INSERT INTO stock_movements (tenant_id, number, movement_type, to_type, to_id, idempotency_key)
                           VALUES (current_tenant_id(), 'X-1', 'stock_in', 'warehouse', ${wh}, ${randomUUID()}) RETURNING id`;
      await tx`SELECT * FROM stock_post(${m.id}, ${p.id}, 'warehouse', ${wh}, 1, 1)`;
    })).rejects.toThrow();
  });

  it('stock unit cannot change once a product has stock history', async () => {
    const [p] = await owner`SELECT p.id, p.stock_unit_id FROM products p WHERE p.tenant_id = ${ids.iscon.tenantId}
                            AND EXISTS (SELECT 1 FROM stock_ledger l WHERE l.product_id = p.id) LIMIT 1`;
    const [u] = await owner`SELECT id FROM units WHERE tenant_id = ${ids.iscon.tenantId} AND id <> ${p.stock_unit_id} LIMIT 1`;
    await expect(inTenant(ids.iscon, (tx) => tx`UPDATE products SET stock_unit_id = ${u.id} WHERE id = ${p.id}`)).rejects.toThrow(/STOCK_UNIT_LOCKED/);
  });
});
