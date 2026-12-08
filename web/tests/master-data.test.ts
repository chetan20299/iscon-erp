// Phase 2 database rules: tenant isolation on master tables, cross-tenant links, numbering, price history.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type Tx } from '../src/lib/db';
import { isValidGstin } from '../src/lib/india';
import { closeAll, demoIds, owner } from './helpers';

let ids: Awaited<ReturnType<typeof demoIds>>;
beforeAll(async () => { ids = await demoIds(); });
afterAll(closeAll);

const ROLLBACK = new Error('rollback');
const inTenant = (ctx: { tenantId: string; userId: string }, fn: (tx: Tx) => Promise<unknown>) =>
  withTenant(ctx, async (tx) => { await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });

const TABLES = ['units', 'product_categories', 'products', 'product_units', 'vendors', 'vendor_products', 'vendor_price_history',
  'warehouses', 'warehouse_bins', 'outlets', 'documents', 'document_blobs', 'document_sequences'];

describe('Phase 2 master data', () => {
  it('seed has the test data the brief asks for', async () => {
    const [c] = await owner`
      SELECT (SELECT count(*) FROM warehouses WHERE tenant_id = ${ids.iscon.tenantId})::int AS w,
             (SELECT count(*) FROM vendors WHERE tenant_id = ${ids.iscon.tenantId})::int AS v,
             (SELECT count(*) FROM outlets WHERE tenant_id = ${ids.iscon.tenantId})::int AS o,
             (SELECT count(*) FROM products WHERE tenant_id = ${ids.iscon.tenantId} AND product_type <> 'finished')::int AS raw,
             (SELECT count(*) FROM products WHERE tenant_id = ${ids.iscon.tenantId} AND product_type = 'finished')::int AS fin`;
    expect(c.w).toBeGreaterThanOrEqual(3); expect(c.v).toBeGreaterThanOrEqual(5); expect(c.o).toBeGreaterThanOrEqual(5);
    expect(c.raw).toBeGreaterThanOrEqual(20); expect(c.fin).toBeGreaterThanOrEqual(10);
  });

  it('every master table is tenant-isolated', async () => {
    await withTenant(ids.chai, async (tx) => {
      for (const t of TABLES) {
        const rows = await tx`SELECT DISTINCT tenant_id FROM ${tx(t)}`;
        expect(rows.every((r) => r.tenant_id === ids.chai.tenantId), t).toBe(true);
      }
      expect(await tx`SELECT id FROM outlets`).toHaveLength(0);
    });
  });

  it('cannot make another tenant\'s user the owner of an outlet', async () => {
    const [o] = await owner`SELECT id FROM outlets WHERE tenant_id = ${ids.iscon.tenantId} LIMIT 1`;
    await expect(inTenant(ids.iscon, (tx) => tx`UPDATE outlets SET franchise_owner_id = ${ids.chai.userId} WHERE id = ${o.id}`))
      .rejects.toThrow(/foreign key/);
  });

  it('cannot supply an outlet from another tenant\'s warehouse', async () => {
    const [w] = await owner`INSERT INTO warehouses (tenant_id, code, name) VALUES (${ids.chai.tenantId}, 'WH-T1', 'Temp') RETURNING id`;
    try {
      const [o] = await owner`SELECT id FROM outlets WHERE tenant_id = ${ids.iscon.tenantId} LIMIT 1`;
      await expect(inTenant(ids.iscon, (tx) => tx`UPDATE outlets SET supply_warehouse_id = ${w.id} WHERE id = ${o.id}`)).rejects.toThrow(/foreign key/);
    } finally {
      await owner`DELETE FROM audit_logs WHERE entity_id = ${w.id}`.catch(() => {}); // append-only: may refuse, harmless
      await owner`DELETE FROM warehouses WHERE id = ${w.id}`;
    }
  });

  it('the app cannot delete master records', async () => {
    await expect(inTenant(ids.iscon, (tx) => tx`DELETE FROM products`)).rejects.toThrow(/permission denied/);
    await expect(inTenant(ids.iscon, (tx) => tx`DELETE FROM vendors`)).rejects.toThrow(/permission denied/);
  });

  it('document numbers run without gaps per tenant', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const a = (await tx`SELECT next_number('test_seq', 'T-') AS n`)[0].n;
      const b = (await tx`SELECT next_number('test_seq', 'T-') AS n`)[0].n;
      expect(a).toBe('T-0001'); expect(b).toBe('T-0002');
    });
  });

  it('vendor price changes are kept as history', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const [vp] = await tx`SELECT id, price FROM vendor_products LIMIT 1`;
      const before = (await tx`SELECT count(*)::int AS n FROM vendor_price_history WHERE vendor_product_id = ${vp.id}`)[0].n;
      await tx`UPDATE vendor_products SET price = price + 1 WHERE id = ${vp.id}`;
      await tx`UPDATE vendor_products SET lead_time_days = 9 WHERE id = ${vp.id}`; // not a price change
      const after = (await tx`SELECT count(*)::int AS n FROM vendor_price_history WHERE vendor_product_id = ${vp.id}`)[0].n;
      expect(after).toBe(before + 1);
    });
  });

  it('seeded vendor GSTINs pass the checksum', async () => {
    const rows = await owner`SELECT gstin FROM vendors WHERE gstin IS NOT NULL`;
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(isValidGstin(r.gstin), r.gstin).toBe(true);
    expect(isValidGstin('24AAPFA5678M1ZA')).toBe(false);
  });
});
