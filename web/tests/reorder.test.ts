import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { withTenant, type Tx } from '../src/lib/db';
import { makeT } from '../src/lib/i18n';
import { stockCatalog } from '../src/lib/inventory';
import { inUnit, lowStock, outletSuggestion, parseLevels, saveOutletLevels, shortfall, warehouseSuggestion } from '../src/lib/reorder';
import { closeAll, demoIds } from './helpers';

const ROLLBACK = new Error('rollback');
const rolled = (ctx: { tenantId: string; userId: string }, fn: (tx: Tx) => Promise<void>) =>
  withTenant(ctx, async (tx) => { await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
const admin = (ids: { tenantId: string; userId: string }) =>
  ({ ...ids, role: { id: '', name: 'Brand Admin', code: 'brand_admin' }, scope: { brandId: null, outletIds: [], warehouseIds: [] } });
const form = (o: Record<string, string>) => { const fd = new FormData(); for (const [k, v] of Object.entries(o)) fd.set(k, v); return fd; };
const P = '00000000-0000-4000-8000-000000000001';
const T = makeT('en', {});
const onOrder = async (tx: Tx, type: 'warehouse' | 'outlet', loc: string, product: string) =>
  Number((await tx`SELECT l.on_order FROM (${type === 'warehouse' ? lowStock(tx, [loc], []) : lowStock(tx, [], [loc])}) l WHERE l.product_id = ${product}`)[0].on_order);

describe('reorder maths', () => {
  it('orders the reorder quantity, but at least enough to reach the level', () => {
    expect(shortfall(2, 10, null)).toBe(8);
    expect(shortfall(2, 10, 20)).toBe(20);
    expect(shortfall(2, 10, 5)).toBe(8);
    expect(shortfall(11, 10, 20)).toBe(0); // above the level
    expect(shortfall(0, 0, 20)).toBe(0); // no level = off
    expect(shortfall(-3, 10, null)).toBe(13); // negative stock still counts
  });
  it('rounds bigger units up to whole packs', () => {
    expect(inUnit(30, 25)).toBe(2);
    expect(inUnit(50, 25)).toBe(2);
    expect(inUnit(1.23456, 1)).toBe(1.2346);
  });
  it('parses the levels form strictly', () => {
    expect(parseLevels(form({ outletId: 'x', [`l:${P}`]: '5', [`q:${P}`]: '' }))).toEqual([{ productId: P, level: 5, qty: null }]);
    expect(parseLevels(form({ [`l:${P}`]: '', [`q:${P}`]: '12.5' }))).toEqual([{ productId: P, level: 0, qty: 12.5 }]);
    expect(parseLevels(form({ [`l:${P}`]: '1', [`q:${P}`]: '0' }))[0].qty).toBeNull();
    expect(parseLevels(form({ 'l:not-a-uuid': '5' }))).toEqual([]); // unknown fields are ignored
    for (const bad of ['-1', '1e5', 'abc', '1.23456', '1234567890']) expect(() => parseLevels(form({ [`l:${P}`]: bad }))).toThrow(/plain numbers/);
  });
});

describe('outlet reorder levels and suggestions (database)', () => {
  afterAll(closeAll);

  it('saves outlet levels, lists the outlet as low and suggests an outlet order', async () => {
    const ids = await demoIds();
    await rolled(ids.iscon, async (tx) => {
      const [o] = await tx`SELECT id FROM outlets WHERE status = 'active' ORDER BY name LIMIT 1`;
      const cat = (await stockCatalog(tx));
      const item = cat[0];
      expect(o && item).toBeTruthy();
      const n = await saveOutletLevels(tx, admin(ids.iscon), o.id, [{ productId: item.id, level: 1e6, qty: null }]);
      expect(n).toBe(1);
      expect(await saveOutletLevels(tx, admin(ids.iscon), o.id, [{ productId: item.id, level: 1e6, qty: null }])).toBe(0); // unchanged
      const low = await tx`SELECT * FROM (${lowStock(tx, [], [o.id])}) l WHERE l.product_id = ${item.id}`;
      expect(low).toHaveLength(1);
      const lines = await outletSuggestion(tx, o.id, cat);
      const line = lines.find((l) => l.productId === item.id)!;
      expect(Number(line.qty)).toBeCloseTo(1e6 - Number(low[0].qty), 3);
      // Clearing sets 0 (never deletes) and the item is no longer low.
      expect(await saveOutletLevels(tx, admin(ids.iscon), o.id, [{ productId: item.id, level: 0, qty: null }])).toBe(1);
      expect(await tx`SELECT * FROM (${lowStock(tx, [], [o.id])}) l WHERE l.product_id = ${item.id}`).toHaveLength(0);
      const [kept] = await tx`SELECT reorder_level FROM outlet_reorder_levels WHERE outlet_id = ${o.id} AND product_id = ${item.id}`;
      expect(Number(kept.reorder_level)).toBe(0);
    });
  });

  it('suggests a purchase request with the shortfall for a warehouse below its level', async () => {
    const ids = await demoIds();
    await rolled(ids.iscon, async (tx) => {
      const [w] = await tx`SELECT DISTINCT location_id AS id FROM stock_balances WHERE location_type = 'warehouse' LIMIT 1`;
      expect(w).toBeTruthy();
      const cat = await stockCatalog(tx);
      const item = cat[0];
      await tx`UPDATE products SET reorder_level = 1000000, reorder_qty = NULL WHERE id = ${item.id}`;
      const lines = await warehouseSuggestion(tx, w.id, cat, T);
      const line = lines.find((l) => l.productId === item.id)!;
      expect(line).toBeTruthy();
      expect(Number(line.qty)).toBeGreaterThan(0);
      expect(item.units.some((u) => u.id === line.unitId)).toBe(true);
    });
  });

  it('subtracts stock already on order for a warehouse; cancelled / rejected orders do not count', async () => {
    const ids = await demoIds();
    await rolled(ids.iscon, async (tx) => {
      const [w] = await tx`SELECT DISTINCT location_id AS id FROM stock_balances WHERE location_type = 'warehouse' LIMIT 1`;
      const [v] = await tx`SELECT id FROM vendors LIMIT 1`;
      const cat = await stockCatalog(tx);
      const item = cat[0];
      const unit = item.units.find((u) => u.factor === 1)!;
      await tx`UPDATE products SET reorder_level = 1000000, reorder_qty = NULL WHERE id = ${item.id}`;
      const [low] = await tx`SELECT * FROM (${lowStock(tx, [w.id], [])}) l WHERE l.product_id = ${item.id}`;
      const need = 1e6 - Number(low.qty);
      const base = Number(low.on_order);
      const po = async (status: string, qty: number, factor = 1) => {
        const [o] = await tx`INSERT INTO purchase_orders (tenant_id, number, vendor_id, warehouse_id, status, subtotal, tax_total, total, idempotency_key)
          VALUES (${ids.iscon.tenantId}, ${'T-' + randomUUID()}, ${v.id}, ${w.id}, ${status}, 0, 0, 0, ${randomUUID()}) RETURNING id`;
        const [l] = await tx`INSERT INTO purchase_order_lines (tenant_id, order_id, line_no, product_id, unit_id, factor, qty, rate, gst_rate)
          VALUES (${ids.iscon.tenantId}, ${o.id}, 1, ${item.id}, ${unit.id}, ${factor}, ${qty}, 0, 0) RETURNING id`;
        return { order: o.id as string, line: l.id as string };
      };
      const pr = async (status: string, qty: number) => {
        const [r] = await tx`INSERT INTO purchase_requests (tenant_id, number, warehouse_id, status, idempotency_key)
          VALUES (${ids.iscon.tenantId}, ${'T-' + randomUUID()}, ${w.id}, ${status}, ${randomUUID()}) RETURNING id`;
        await tx`INSERT INTO purchase_request_lines (tenant_id, request_id, product_id, unit_id, qty) VALUES (${ids.iscon.tenantId}, ${r.id}, ${item.id}, ${unit.id}, ${qty})`;
      };
      // Cancelled / rejected orders and rejected / cancelled / ordered requests do not count.
      await po('cancelled', 1e5); await po('rejected', 1e5); await po('received', 1e5); await po('closed', 1e5);
      await pr('rejected', 1e5); await pr('cancelled', 1e5); await pr('ordered', 1e5);
      expect(await onOrder(tx, 'warehouse', w.id, item.id)).toBeCloseTo(base, 3);
      // An open order of 250 packs of 2, 100 packs received: 300 still coming.
      const open = await po('partly_received', 250, 2);
      const [g] = await tx`INSERT INTO goods_receipts (tenant_id, number, order_id, vendor_id, warehouse_id, idempotency_key)
        VALUES (${ids.iscon.tenantId}, ${'T-' + randomUUID()}, ${open.order}, ${v.id}, ${w.id}, ${randomUUID()}) RETURNING id`;
      await tx`INSERT INTO goods_receipt_lines (tenant_id, receipt_id, order_line_id, product_id, received_qty, accepted_qty, rejected_qty)
        VALUES (${ids.iscon.tenantId}, ${g.id}, ${open.line}, ${item.id}, 100, 100, 0)`;
      expect(await onOrder(tx, 'warehouse', w.id, item.id)).toBeCloseTo(base + 300, 3);
      const line = (await warehouseSuggestion(tx, w.id, cat, T)).find((l) => l.productId === item.id)!;
      const f = item.units.find((u) => u.id === line.unitId)!.factor;
      expect(Number(line.qty)).toBe(inUnit(need - base - 300, f));
      expect(line.hint).toContain('purchasing.stk.onOrderN'); // empty dictionary: keys show as is
      // A request covering the rest: the item drops out of the suggestion.
      await pr('submitted', need - base - 300);
      expect((await warehouseSuggestion(tx, w.id, cat, T)).find((l) => l.productId === item.id)).toBeUndefined();
    });
  });

  it('subtracts outlet orders not yet received from the outlet suggestion', async () => {
    const ids = await demoIds();
    await rolled(ids.iscon, async (tx) => {
      const [o] = await tx`SELECT id FROM outlets WHERE status = 'active' ORDER BY name LIMIT 1`;
      const [w] = await tx`SELECT id FROM warehouses LIMIT 1`;
      const cat = await stockCatalog(tx);
      const item = cat[0];
      const unit = item.units.find((u) => u.factor === 1)!;
      await saveOutletLevels(tx, admin(ids.iscon), o.id, [{ productId: item.id, level: 1e6, qty: null }]);
      const base = await onOrder(tx, 'outlet', o.id, item.id);
      const order = async (status: string, qty: number, approved: number | null, dispatched: number | null) => {
        const [f] = await tx`INSERT INTO franchise_orders (tenant_id, number, outlet_id, warehouse_id, status, tax_type, subtotal, tax_total, total, idempotency_key)
          VALUES (${ids.iscon.tenantId}, ${'T-' + randomUUID()}, ${o.id}, ${w.id}, ${status}, 'intra', 0, 0, 0, ${randomUUID()}) RETURNING id`;
        await tx`INSERT INTO franchise_order_lines (tenant_id, order_id, line_no, product_id, unit_id, factor, qty, rate, gst_rate, approved_qty, dispatched_qty)
          VALUES (${ids.iscon.tenantId}, ${f.id}, 1, ${item.id}, ${unit.id}, 2, ${qty}, 0, 0, ${approved}, ${dispatched})`;
      };
      await order('cancelled', 1e5, null, null); await order('rejected', 1e5, null, null); await order('received', 1e5, 1e5, 1e5);
      expect(await onOrder(tx, 'outlet', o.id, item.id)).toBeCloseTo(base, 3);
      await order('dispatched', 100, 80, 60); // in transit: 60 packs of 2
      await order('submitted', 10, null, null); // waiting: 10 packs of 2
      expect(await onOrder(tx, 'outlet', o.id, item.id)).toBeCloseTo(base + 140, 3);
      const [low] = await tx`SELECT qty FROM (${lowStock(tx, [], [o.id])}) l WHERE l.product_id = ${item.id}`;
      const line = (await outletSuggestion(tx, o.id, cat)).find((l) => l.productId === item.id)!;
      expect(Number(line.qty)).toBeCloseTo(1e6 - Number(low.qty) - base - 140, 3);
    });
  });

  it('keeps tenants apart', async () => {
    const ids = await demoIds();
    let isconOutlet = '';
    let isconItem = '';
    await withTenant(ids.iscon, async (tx) => {
      isconOutlet = (await tx`SELECT id FROM outlets LIMIT 1`)[0].id;
      isconItem = (await stockCatalog(tx))[0].id;
    });
    await rolled(ids.chai, async (tx) => {
      // Another business cannot set levels on Iscon's outlet, nor see any of its rows.
      await expect(saveOutletLevels(tx, admin(ids.chai), isconOutlet, [{ productId: isconItem, level: 5, qty: null }])).rejects.toThrow(/your own outlets/);
      expect(await tx`SELECT 1 FROM outlet_reorder_levels WHERE outlet_id = ${isconOutlet}`).toHaveLength(0);
      expect(await outletSuggestion(tx, isconOutlet, await stockCatalog(tx))).toEqual([]);
      // A forged row with Iscon's tenant id is refused by RLS.
      await expect(tx`INSERT INTO outlet_reorder_levels (tenant_id, outlet_id, product_id, reorder_level)
        VALUES (${ids.iscon.tenantId}, ${isconOutlet}, ${isconItem}, 5)`).rejects.toThrow();
    });
  });
});
