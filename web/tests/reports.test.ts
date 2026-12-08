// Phase 7 reports: numbers on known data, CSV / xlsx escaping and the formula-injection guard,
// franchise scope (own outlets only, never vendor payables), tenant isolation and plan gating.
import { randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type Tx } from '../src/lib/db';
import { toCsv, toXlsx } from '../src/lib/export';
import { ALL_PERMISSIONS } from '../src/lib/permissions';
import { FEATURES } from '../src/lib/plans';
import { REPORTS, parseFilters, reportAccess, runReport, type Ctx, type Filters, type Row } from '../src/lib/reports';
import { istToday, postSale } from '../src/lib/sales';
import { closeAll, demoIds, owner } from './helpers';

const ALL = Object.keys(FEATURES);
async function ctxFor(email: string, features: string[] = ALL): Promise<Ctx> {
  const [m] = await owner`
    SELECT m.tenant_id, u.id AS user_id, m.brand_id, m.outlet_ids, m.warehouse_ids, r.id AS role_id, r.name, r.code, r.permissions
    FROM users u JOIN memberships m ON m.user_id = u.id JOIN roles r ON r.id = m.role_id WHERE u.email = ${email}`;
  return {
    tenantId: m.tenant_id, userId: m.user_id, role: { id: m.role_id, name: m.name, code: m.code },
    scope: { brandId: m.brand_id, outletIds: m.outlet_ids, warehouseIds: m.warehouse_ids },
    permissions: m.code === 'brand_admin' ? [...ALL_PERMISSIONS] : m.permissions,
    subscription: { features } as Ctx['subscription'],
  };
}

const ROLLBACK = new Error('rollback');
const inTenant = (ctx: Ctx, fn: (tx: Tx) => Promise<unknown>) =>
  withTenant(ctx, async (tx) => { await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
const run = (tx: Tx, ctx: Ctx, name: string, f: Partial<Filters> = {}) => runReport(tx, ctx, name, { ...parseFilters({}), ...f });
const find = (rows: Row[], k: string, v: unknown) => rows.find((r) => r[k] === v);
const num = (r: Row | undefined, k: string) => Number(r?.[k] ?? 0);

let ids: Awaited<ReturnType<typeof demoIds>>;
let ho: Ctx, fo: Ctx, chai: Ctx;
let outlet: string, panipuri: string, ragda: string;
beforeAll(async () => {
  ids = await demoIds();
  [ho, fo, chai] = [await ctxFor('owner@iscon.local'), await ctxFor('franchise1@iscon.local'), await ctxFor('owner@chai.local')];
  const t = ids.iscon.tenantId;
  [{ id: outlet }] = await owner`SELECT id FROM outlets WHERE tenant_id = ${t} AND name = 'Bopal Cart'`;
  const p = async (n: string) => (await owner`SELECT id FROM products WHERE tenant_id = ${t} AND name = ${n}`)[0].id as string;
  [panipuri, ragda] = [await p('Panipuri (6 pcs)'), await p('Ragda pattice')];
});
afterAll(closeAll);

describe('report numbers on known data', () => {
  it('a ₹540 cash sale moves sales by day, items, payment split, GST summary and item margin by exactly its amounts', async () => {
    await inTenant(ho, async (tx) => {
      const today = istToday(), f = { from: today, to: today, outlet };
      const before = await Promise.all(['sales-daily', 'sales-items', 'payment-modes', 'gst-summary', 'item-margin'].map((n) => run(tx, ho, n, f)));
      await postSale(tx, ids.iscon, { key: randomUUID(), outletId: outlet, businessDate: today, source: 'manual',
        lines: [{ productId: panipuri, qty: 10 }, { productId: ragda, qty: 2 }], pay: { cash: 540 } }); // 10 × ₹40 + 2 × ₹70, 5% GST inside
      const [day, items, pay, gst, margin] = await Promise.all(['sales-daily', 'sales-items', 'payment-modes', 'gst-summary', 'item-margin'].map((n) => run(tx, ho, n, f)));

      expect(num(find(day.rows, 'day', today), 'net') - num(find(before[0].rows, 'day', today), 'net')).toBeCloseTo(540, 2);
      expect(num(find(day.rows, 'day', today), 'tax') - num(find(before[0].rows, 'day', today), 'tax')).toBeCloseTo(25.72, 2);
      expect(num(find(day.rows, 'day', today), 'cash') - num(find(before[0].rows, 'day', today), 'cash')).toBeCloseTo(540, 2);

      expect(num(find(items.rows, 'item', 'Panipuri (6 pcs)'), 'qty') - num(find(before[1].rows, 'item', 'Panipuri (6 pcs)'), 'qty')).toBeCloseTo(10, 4);
      expect(num(find(items.rows, 'item', 'Panipuri (6 pcs)'), 'amount') - num(find(before[1].rows, 'item', 'Panipuri (6 pcs)'), 'amount')).toBeCloseTo(400, 2);

      expect(num(find(pay.rows, 'mode', 'Cash'), 'amount') - num(find(before[2].rows, 'mode', 'Cash'), 'amount')).toBeCloseTo(540, 2);

      const g = (d: typeof gst) => num(d.rows.find((r) => r.month === today.slice(0, 7) && r.rate === 5), 'sales_gst');
      expect(g(gst) - g(before[3])).toBeCloseTo(25.71, 1); // 540 × 5 / 105

      expect(find(margin.rows, 'item', 'Ragda pattice')?.recipe).toBe('No recipe'); // no recipe → no made-up cost
      const pm = find(margin.rows, 'item', 'Panipuri (6 pcs)');
      expect(pm?.recipe).toBe('Yes');
      expect(num(pm, 'margin')).toBeCloseTo(num(pm, 'sales') - num(pm, 'cost'), 2);
    });
  });

  it('every report runs for head office with every filter set and returns its declared columns', async () => {
    await inTenant(ho, async (tx) => {
      const [w] = await tx`SELECT id FROM warehouses LIMIT 1`, [v] = await tx`SELECT id FROM vendors LIMIT 1`;
      for (const name of Object.keys(REPORTS)) {
        for (const f of [{ from: '2020-01-01', to: istToday() }, { from: '2020-01-01', to: istToday(), outlet, warehouse: w?.id, vendor: v?.id, product: panipuri, days: 90 }]) {
          const r = await run(tx, ho, name, f);
          for (const row of r.rows) expect(Object.keys(row)).toEqual(r.columns.map((c) => c.key));
        }
      }
    });
  });

  it('stock value tile equals the sum of stock balances in scope; the cap marks a report as cut', async () => {
    await inTenant(ho, async (tx) => {
      const r = await run(tx, ho, 'stock-on-hand');
      const [s] = await tx`SELECT coalesce(sum(b.qty * b.avg_cost), 0)::float AS v FROM stock_balances b
        WHERE b.qty > 0 AND (b.location_type, b.location_id) IN (SELECT 'warehouse', id FROM warehouses WHERE status = 'active' UNION ALL SELECT 'outlet', id FROM outlets WHERE status = 'active')`;
      expect(Number(r.tiles[0].value)).toBeCloseTo(s.v, 2);
      if (r.rows.length > 1) expect((await runReport(tx, ho, 'stock-on-hand', parseFilters({}), 1)).truncated).toBe(true);
    });
  });
});

describe('exports', () => {
  it('CSV has a BOM, quotes commas / quotes / newlines and neutralises formula cells', () => {
    const csv = toCsv(['Name', 'Amount'], [['=HYPERLINK("x")', 12.5], ['+91 cmd', -40], ['-2+3', null], ['@SUM(A1)', 0], ['a,"b"\nc', 1]]);
    expect(csv.startsWith('﻿')).toBe(true);
    const lines = csv.slice(1).split('\r\n');
    expect(lines[0]).toBe('Name,Amount');
    expect(lines[1]).toBe(`"'=HYPERLINK(""x"")",12.5`);
    expect(lines[2]).toBe(`'+91 cmd,-40`); // numbers (even negative) stay numbers
    expect(lines[3]).toBe(`'-2+3,`);
    expect(lines[4]).toBe(`'@SUM(A1),0`);
    expect(csv).toContain('"a,""b""\nc",1');
  });

  it('xlsx is a valid zip with the sheet XML-escaped and guarded', () => {
    const buf = toXlsx('Sales: by/day', ['Item', 'Qty'], [['<b>&', 3], ['=1+1', 2.5]]);
    expect(buf.subarray(0, 4).toString('hex')).toBe('504b0304');
    const files = new Map<string, string>();
    for (let o = 0; buf.readUInt32LE(o) === 0x04034b50;) {
      const size = buf.readUInt32LE(o + 18), nameLen = buf.readUInt16LE(o + 26), extra = buf.readUInt16LE(o + 28);
      const name = buf.subarray(o + 30, o + 30 + nameLen).toString();
      files.set(name, inflateRawSync(buf.subarray(o + 30 + nameLen + extra, o + 30 + nameLen + extra + size)).toString());
      o += 30 + nameLen + extra + size;
    }
    expect([...files.keys()]).toEqual(['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/worksheets/sheet1.xml']);
    const sheet = files.get('xl/worksheets/sheet1.xml')!;
    expect(sheet).toContain('&lt;b&gt;&amp;');
    expect(sheet).toContain("'=1+1");
    expect(sheet).toContain('<c><v>2.5</v></c>');
    expect(files.get('xl/workbook.xml')).toContain('name="Sales  by day"');
  });

  it('filters from the URL are validated', () => {
    const f = parseFilters({ from: '2026-02-30', to: '2026-01-01', outlet: "x' OR 1=1", days: '999', vendor: randomUUID() });
    expect(f.from <= f.to).toBe(true);
    expect(f.from).not.toBe('2026-02-30');
    expect(f.outlet).toBeUndefined();
    expect(f.days).toBe(30);
    expect(f.vendor).toBeDefined();
    expect(parseFilters({ from: '2026-03-10', to: '2026-03-01' })).toMatchObject({ from: '2026-03-01', to: '2026-03-10' });
  });
});

describe('scope and isolation', () => {
  it('a franchise owner sees only own outlets and no warehouses, and never vendor payables or input GST', async () => {
    const mine = (await owner`SELECT name FROM outlets WHERE franchise_owner_id = ${fo.userId} OR id = ANY(${fo.scope.outletIds}::uuid[])`).map((r) => r.name);
    expect(mine.length).toBeGreaterThan(0);
    for (const n of ['vendor-ageing', 'purchase-register', 'gst-summary']) expect(reportAccess(fo, n)).toEqual({ ok: false, reason: 'forbidden' });
    expect(reportAccess(fo, 'outlet-dues-ageing').ok).toBe(true);
    await inTenant(fo, async (tx) => {
      const from = '2020-01-01', to = istToday();
      for (const r of (await run(tx, fo, 'sales-outlet', { from, to })).rows) expect(mine).toContain(r.outlet);
      for (const r of (await run(tx, fo, 'outlet-dues-ageing')).rows) expect(mine).toContain(r.outlet);
      for (const r of (await run(tx, fo, 'stock-on-hand')).rows) { expect(r.kind).toBe('Outlet'); expect(mine).toContain(r.location); }
      // Asking for someone else's outlet by id returns nothing.
      const [other] = await tx`SELECT id FROM outlets WHERE NOT (name = ANY(${mine}::text[])) LIMIT 1`;
      if (other) expect((await run(tx, fo, 'sales-daily', { from, to, outlet: other.id })).rows).toEqual([]);
    });
  });

  it('another business never sees Iscon data, even when it asks for an Iscon outlet', async () => {
    const isconOutlets = (await owner`SELECT name FROM outlets WHERE tenant_id = ${ids.iscon.tenantId}`).map((r) => r.name);
    const isconVendors = (await owner`SELECT name FROM vendors WHERE tenant_id = ${ids.iscon.tenantId}`).map((r) => r.name);
    await inTenant(chai, async (tx) => {
      const from = '2020-01-01', to = istToday();
      expect((await run(tx, chai, 'sales-items', { from, to, outlet })).rows).toEqual([]);
      for (const r of (await run(tx, chai, 'sales-outlet', { from, to })).rows) expect(isconOutlets).not.toContain(r.outlet);
      for (const r of (await run(tx, chai, 'vendor-ageing')).rows) expect(isconVendors).not.toContain(r.vendor);
      expect((await run(tx, chai, 'purchase-register', { from, to })).rows.every((r) => !isconVendors.includes(r.vendor as string))).toBe(true);
    });
  });
});

describe('plan and permission gating', () => {
  it('basic plans get basic reports only; detailed ones point to the upgrade', async () => {
    const basic = { ...ho, subscription: { features: ['reports_basic'] } as Ctx['subscription'] };
    expect(reportAccess(basic, 'sales-daily')).toEqual({ ok: true });
    expect(reportAccess(basic, 'gst-summary')).toEqual({ ok: false, reason: 'plan', feature: 'reports_advanced' });
    expect(reportAccess(basic, 'stock-movements')).toEqual({ ok: false, reason: 'plan', feature: 'reports_advanced' });
    expect(reportAccess(basic, 'purchase-register')).toEqual({ ok: false, reason: 'plan', feature: 'purchases' });
    expect(reportAccess({ ...ho, subscription: null }, 'sales-daily')).toEqual({ ok: false, reason: 'plan', feature: 'reports_basic' });
  });

  it('unknown names and people without reports.view are refused', async () => {
    expect(reportAccess(ho, 'nope')).toEqual({ ok: false, reason: 'not_found' });
    expect(reportAccess(ho, '__proto__')).toEqual({ ok: false, reason: 'not_found' });
    expect(reportAccess(ho, 'constructor')).toEqual({ ok: false, reason: 'not_found' });
    const cart = await ctxFor('cart1@iscon.local');
    expect(reportAccess(cart, 'sales-daily')).toEqual({ ok: false, reason: 'forbidden' });
  });

  it('every role that views reports can export them after migration 0015', async () => {
    const [r] = await owner`SELECT count(*)::int AS n FROM roles WHERE 'reports.view' = ANY(permissions) AND NOT 'reports.export' = ANY(permissions)`;
    expect(r.n).toBe(0);
  });
});
