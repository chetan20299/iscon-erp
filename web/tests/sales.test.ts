// Phase 6: sales totals and GST, theoretical use from recipe versions, payment split, POS/import de-duplication,
// one active recipe per item, insert-only sales history and tenant isolation.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type Tx } from '../src/lib/db';
import { UserError } from '../src/lib/errors';
import { istToday, postSale } from '../src/lib/sales';
import { closeAll, demoIds, owner } from './helpers';

let ids: Awaited<ReturnType<typeof demoIds>>;
let outlet: string, panipuri: string, bhel: string, ragda: string, potato: string;
beforeAll(async () => {
  ids = await demoIds();
  const t = ids.iscon.tenantId;
  [{ id: outlet }] = await owner`SELECT id FROM outlets WHERE tenant_id = ${t} AND name = 'Bopal Cart'`;
  const p = async (n: string) => (await owner`SELECT id FROM products WHERE tenant_id = ${t} AND name = ${n}`)[0].id as string;
  [panipuri, bhel, ragda, potato] = [await p('Panipuri (6 pcs)'), await p('Bhel puri'), await p('Ragda pattice'), await p('Potato')];
});
afterAll(closeAll);

const ROLLBACK = new Error('rollback');
const inTenant = (ctx: { tenantId: string; userId: string }, fn: (tx: Tx) => Promise<unknown>) =>
  withTenant(ctx, async (tx) => { await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
const fails = (tx: Tx, fn: (sp: Tx) => Promise<unknown>) => tx.savepoint((sp) => fn(sp as Tx));
const sale = (tx: Tx, over: Partial<Parameters<typeof postSale>[2]> = {}) => postSale(tx, ids.iscon, {
  key: randomUUID(), outletId: outlet, businessDate: istToday(), source: 'manual',
  lines: [{ productId: panipuri, qty: 10 }, { productId: ragda, qty: 2 }], pay: { cash: 540 }, ...over });

describe('Phase 6 sales', () => {
  it('totals at menu price with GST inside, and theoretical use from the active recipe', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const r = await sale(tx); // 10 × ₹40 + 2 × ₹70 = ₹540
      const [e] = await tx`SELECT gross::float, net::float, tax::float, cash::float FROM sales_entries WHERE id = ${r.id}`;
      expect(e).toEqual({ gross: 540, net: 540, tax: 25.72, cash: 540 }); // 5% inside: 19.05 + 6.67
      expect(r.noRecipe).toEqual(['Ragda pattice']);
      const [u] = await tx`SELECT qty::float FROM sales_consumption WHERE entry_id = ${r.id} AND product_id = ${potato}`;
      expect(u.qty).toBeCloseTo(0.4); // 10 plates × 40 g
    });
  });

  it('a new recipe version is used from then on; old sales keep theirs; only one active version', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const [old] = await tx`SELECT id FROM recipes WHERE product_id = ${bhel} AND status = 'active'`;
      await tx`UPDATE recipes SET status = 'retired', retired_at = now() WHERE id = ${old.id}`;
      const [nv] = await tx`INSERT INTO recipes (tenant_id, product_id, version, yield_qty) VALUES (current_tenant_id(), ${bhel}, 99, 2) RETURNING id`;
      const [{ id: unit }] = await tx`SELECT stock_unit_id AS id FROM products WHERE id = ${potato}`;
      await tx`INSERT INTO recipe_lines (tenant_id, recipe_id, line_no, product_id, qty, unit_id, factor) VALUES (current_tenant_id(), ${nv.id}, 1, ${potato}, 0.1, ${unit}, 1)`;
      const r = await sale(tx, { lines: [{ productId: bhel, qty: 4 }], pay: { upi: 200 } });
      const [l] = await tx`SELECT recipe_id FROM sales_lines WHERE entry_id = ${r.id}`;
      expect(l.recipe_id).toBe(nv.id);
      const [u] = await tx`SELECT qty::float FROM sales_consumption WHERE entry_id = ${r.id}`;
      expect(u.qty).toBeCloseTo(0.2); // 4 ÷ yield 2 × 0.1 kg
      await expect(fails(tx, (sp) => sp`INSERT INTO recipes (tenant_id, product_id, version) VALUES (current_tenant_id(), ${bhel}, 100)`)).rejects.toThrow(/recipes_one_active/);
    });
  });

  it('cash + UPI + card + other must equal sales after discount; a POS without a split goes to “other”', async () => {
    await inTenant(ids.iscon, async (tx) => {
      await expect(fails(tx, (sp) => sale(sp, { pay: { cash: 500 } }))).rejects.toThrow(UserError);
      await sale(tx, { discount: 40, pay: { cash: 300, upi: 200 } });
      const r = await sale(tx, { source: 'pos', externalRef: 'B-' + randomUUID().slice(0, 6), pay: {} });
      const [e] = await tx`SELECT other::float FROM sales_entries WHERE id = ${r.id}`;
      expect(e.other).toBe(540);
    });
  });

  it('the same POS bill or import batch is never posted twice', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const ref = 'B-' + randomUUID().slice(0, 8);
      const a = await sale(tx, { source: 'pos', externalRef: ref });
      const b = await sale(tx, { source: 'pos', externalRef: ref });
      expect(b).toMatchObject({ id: a.id, duplicate: true });
      const key = randomUUID();
      const c = await sale(tx, { key }), d = await sale(tx, { key });
      expect(d).toMatchObject({ id: c.id, duplicate: true });
    });
  });

  it('refuses future dates, items not on the menu and negative amounts', async () => {
    await inTenant(ids.iscon, async (tx) => {
      await expect(fails(tx, (sp) => sale(sp, { businessDate: '2099-01-01' }))).rejects.toThrow(/future/);
      await expect(fails(tx, (sp) => sale(sp, { lines: [{ productId: potato, qty: 1 }], pay: { cash: 0 } }))).rejects.toThrow(/not on the menu/);
      await expect(fails(tx, (sp) => sale(sp, { pay: { cash: 600, upi: -60 } }))).rejects.toThrow(UserError);
    });
  });

  it('keeps sales history insert-only for the app', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const r = await sale(tx);
      await expect(fails(tx, (sp) => sp`UPDATE sales_entries SET net = 1 WHERE id = ${r.id}`)).rejects.toThrow(/permission denied/);
      await expect(fails(tx, (sp) => sp`UPDATE sales_lines SET qty = 1 WHERE entry_id = ${r.id}`)).rejects.toThrow(/permission denied/);
      await expect(fails(tx, (sp) => sp`DELETE FROM sales_entries WHERE id = ${r.id}`)).rejects.toThrow(/permission denied/);
      await expect(fails(tx, (sp) => sp`DELETE FROM recipe_lines`)).rejects.toThrow(/permission denied/);
      await expect(fails(tx, (sp) => sp`UPDATE sales_entries SET status = 'reversed' WHERE id = ${r.id}`)).rejects.toThrow(/sales_entries_check/); // needs a note
      await tx`UPDATE sales_entries SET status = 'reversed', status_note = 'wrong outlet' WHERE id = ${r.id}`;
    });
  });

  it('shows one business nothing of another', async () => {
    await inTenant(ids.chai, async (tx) => {
      const [r] = await tx`SELECT (SELECT count(*) FROM sales_entries)::int AS s, (SELECT count(*) FROM recipes)::int AS r,
        (SELECT count(*) FROM sales_consumption)::int AS c, (SELECT count(*) FROM api_keys)::int AS k`;
      expect(r).toEqual({ s: 0, r: 0, c: 0, k: 0 });
      await expect(fails(tx, (sp) => sale(sp))).rejects.toThrow(); // Iscon's outlet and products do not exist here
    });
  });
});
