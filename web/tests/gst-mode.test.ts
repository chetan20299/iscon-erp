// GST price mode: inclusive / exclusive maths for sales, franchise and purchase prices, the per-document
// snapshot that never changes, the default reproducing the original numbers, and tenant isolation.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type Tx } from '../src/lib/db';
import { orderCatalog } from '../src/lib/franchise';
import { lineGst, pricesIncludeGst, rupeesInWords } from '../src/lib/gst';
import { computeTotals, gstInclusiveNow } from '../src/lib/purchasing';
import { istToday, postSale } from '../src/lib/sales';
import { closeAll, demoIds, owner } from './helpers';

let ids: Awaited<ReturnType<typeof demoIds>>;
let outlet: string, panipuri: string, ragda: string;
beforeAll(async () => {
  ids = await demoIds();
  const t = ids.iscon.tenantId;
  [{ id: outlet }] = await owner`SELECT id FROM outlets WHERE tenant_id = ${t} AND name = 'Bopal Cart'`;
  const p = async (n: string) => (await owner`SELECT id FROM products WHERE tenant_id = ${t} AND name = ${n}`)[0].id as string;
  [panipuri, ragda] = [await p('Panipuri (6 pcs)'), await p('Ragda pattice')];
});
afterAll(closeAll);

const ROLLBACK = new Error('rollback');
const inTenant = (ctx: { tenantId: string; userId: string }, fn: (tx: Tx) => Promise<unknown>) =>
  withTenant(ctx, async (tx) => { await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
const fails = (tx: Tx, fn: (sp: Tx) => Promise<unknown>) => tx.savepoint((sp) => fn(sp as Tx));
const setMode = (tx: Tx, mode: string) => tx`INSERT INTO purchase_settings (tenant_id, gst_price_mode) VALUES (current_tenant_id(), ${mode})
  ON CONFLICT (tenant_id) DO UPDATE SET gst_price_mode = EXCLUDED.gst_price_mode`;
const sale = (tx: Tx, pay: number) => postSale(tx, ids.iscon, { key: randomUUID(), outletId: outlet, businessDate: istToday(), source: 'manual',
  lines: [{ productId: panipuri, qty: 10 }, { productId: ragda, qty: 2 }], pay: { cash: pay } }); // 10 × ₹40 + 2 × ₹70, 5% GST

describe('GST maths', () => {
  it('exclusive adds GST on top; inclusive takes it out of the price', () => {
    expect(lineGst(3, 100, 18, false)).toEqual({ taxable: 300, tax: 54 });
    expect(lineGst(3, 118, 18, true)).toEqual({ taxable: 300, tax: 54 });
    expect(lineGst(1, 105, 5, true)).toEqual({ taxable: 100, tax: 5 });
    const l = [{ qty: 3, rate: 33.33, gstRate: 5 }, { qty: 1, rate: 100, gstRate: 18 }];
    const inc = computeTotals(l, 'intra', 0, 0, true);
    expect(inc.total).toBe(199.99); // what was entered is what is paid
    expect(r(inc.subtotal + inc.tax)).toBe(199.99);
    expect(inc.cgst + inc.sgst).toBeCloseTo(inc.tax, 10);
    expect(computeTotals(l, 'inter', 0, 0, true).igst).toBe(inc.tax);
    expect(computeTotals(l, 'intra').total).toBe(222.99); // exclusive (default) unchanged
  });
  it('“standard” keeps menu prices with GST and business prices without', () => {
    expect([pricesIncludeGst('standard', 'sales'), pricesIncludeGst('standard', 'franchise'), pricesIncludeGst('standard', 'purchase')]).toEqual([true, false, false]);
    expect(['sales', 'franchise', 'purchase'].map((a) => pricesIncludeGst('inclusive', a as 'sales'))).toEqual([true, true, true]);
    expect(['sales', 'franchise', 'purchase'].map((a) => pricesIncludeGst('exclusive', a as 'sales'))).toEqual([false, false, false]);
  });
  it('writes amounts in Indian words', () => {
    expect(rupeesInWords(125050.5)).toBe('Rupees One Lakh Twenty Five Thousand Fifty and Fifty Paise Only');
    expect(rupeesInWords(23000000)).toBe('Rupees Two Crore Thirty Lakh Only');
    expect(rupeesInWords(0)).toBe('Rupees Zero Only');
  });
});
const r = (n: number) => Math.round(n * 100) / 100;

describe('GST mode in the database', () => {
  it('sales: default = GST inside the menu price; exclusive adds it; each entry keeps its mode', async () => {
    await inTenant(ids.iscon, async (tx) => {
      await setMode(tx, 'standard');
      const a = await sale(tx, 540);
      await setMode(tx, 'exclusive');
      await expect(fails(tx, (sp) => sale(sp, 540))).rejects.toThrow(/must match/); // customer now pays 567
      const b = await sale(tx, 567);
      await setMode(tx, 'inclusive');
      const rows = await tx`SELECT id, gross::float, net::float, tax::float, prices_include_gst FROM sales_entries WHERE id IN (${a.id}, ${b.id})`;
      const byId = Object.fromEntries(rows.map((x) => [x.id, x]));
      expect(byId[a.id]).toMatchObject({ gross: 540, net: 540, tax: 25.72, prices_include_gst: true });
      expect(byId[b.id]).toMatchObject({ gross: 567, net: 567, tax: 27, prices_include_gst: false }); // 400+20, 140+7
      const [l] = await tx`SELECT rate::float, amount::float FROM sales_lines WHERE entry_id = ${b.id} AND product_id = ${panipuri}`;
      expect(l).toEqual({ rate: 40, amount: 420 });
    });
  });

  it('franchise: the cost-based price gets GST added when prices include GST; totals follow the mode', async () => {
    await inTenant(ids.iscon, async (tx) => {
      await setMode(tx, 'inclusive');
      expect(await gstInclusiveNow(tx, 'franchise')).toBe(true);
      const [exc, inc] = [await orderCatalog(tx, false), await orderCatalog(tx, true)];
      const fromCost = exc.find((i) => !i.priced)!;
      const same = inc.find((i) => i.id === fromCost.id)!;
      expect(same.rate).toBeCloseTo(fromCost.rate * (1 + fromCost.gstRate / 100), 3);
      // The outlet pays the same total either way for a cost-priced item.
      const a = computeTotals([{ qty: 4, rate: fromCost.rate, gstRate: fromCost.gstRate }], 'intra');
      const b = computeTotals([{ qty: 4, rate: same.rate, gstRate: same.gstRate }], 'intra', 0, 0, true);
      expect(Math.abs(a.total - b.total)).toBeLessThanOrEqual(0.02);
      await setMode(tx, 'standard');
      expect(await gstInclusiveNow(tx, 'franchise')).toBe(false);
      expect(await gstInclusiveNow(tx, 'purchase')).toBe(false);
      expect(await gstInclusiveNow(tx, 'sales')).toBe(true);
    });
  });

  it('saved documents keep their mode: the snapshot cannot be changed by the app', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const [v] = await tx`SELECT id FROM vendors LIMIT 1`;
      const [w] = await tx`SELECT id FROM warehouses LIMIT 1`;
      const [po] = await tx`INSERT INTO purchase_orders (tenant_id, number, vendor_id, warehouse_id, tax_type, subtotal, tax_total, total, idempotency_key, prices_include_gst)
        VALUES (current_tenant_id(), ${'T-' + randomUUID().slice(0, 8)}, ${v.id}, ${w.id}, 'intra', 100, 5, 105, ${randomUUID()}, true) RETURNING id, prices_include_gst`;
      expect(po.prices_include_gst).toBe(true);
      await setMode(tx, 'exclusive');
      const [again] = await tx`SELECT prices_include_gst, total::float FROM purchase_orders WHERE id = ${po.id}`;
      expect(again).toEqual({ prices_include_gst: true, total: 105 });
      for (const t of ['sales_entries', 'franchise_orders', 'franchise_invoices', 'purchase_orders', 'purchase_invoices']) {
        await expect(fails(tx, (sp) => sp`UPDATE ${sp(t)} SET prices_include_gst = NOT prices_include_gst`)).rejects.toThrow(/permission denied/);
      }
      await expect(fails(tx, (sp) => setMode(sp, 'sometimes'))).rejects.toThrow(/gst_price_mode/);
    });
  });

  it('one business’s mode and logo are invisible to another', async () => {
    await inTenant(ids.chai, async (tx) => {
      await setMode(tx, 'exclusive');
      const rows = await tx`SELECT tenant_id FROM purchase_settings`;
      expect(rows.every((x) => x.tenant_id === ids.chai.tenantId)).toBe(true);
      const [t] = await tx`SELECT count(*)::int AS n FROM tenants WHERE id = ${ids.iscon.tenantId} AND logo_document_id IS NOT NULL`;
      expect(t.n).toBe(0);
      await expect(fails(tx, (sp) => sp`UPDATE tenants SET address = 'x' WHERE id = ${ids.iscon.tenantId} RETURNING id`.then((x) => { if (!x.length) throw new Error('not visible'); })))
        .rejects.toThrow();
    });
    await inTenant(ids.iscon, async (tx) => {
      expect(await gstInclusiveNow(tx, 'franchise')).toBe(false); // Chai's change (rolled back anyway) never applied here
    });
  });
});
