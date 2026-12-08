// Phase 5 money rules in the database: payments settle the oldest invoices first, a payment waiting for
// Head Office settles nothing, bounces undo settlements, no over-settling, no duplicate references,
// insert-only history, tenant isolation and franchise owners never see vendor payables.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type Tx } from '../src/lib/db';
import { SYSTEM_ROLES } from '../src/lib/permissions';
import { closeAll, demoIds, owner } from './helpers';

let ids: Awaited<ReturnType<typeof demoIds>>;
let outlet: string, warehouse: string;
beforeAll(async () => {
  ids = await demoIds();
  [{ id: outlet }] = await owner`SELECT id FROM outlets WHERE tenant_id = ${ids.iscon.tenantId} AND name = 'Manek Chowk Cart'`;
  [{ id: warehouse }] = await owner`SELECT id FROM warehouses WHERE tenant_id = ${ids.iscon.tenantId} AND code = 'WH-01'`;
});
afterAll(closeAll);

const ROLLBACK = new Error('rollback');
const inTenant = (ctx: { tenantId: string; userId: string }, fn: (tx: Tx) => Promise<unknown>) =>
  withTenant(ctx, async (tx) => { await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
const fails = (tx: Tx, fn: (sp: Tx) => Promise<unknown>) => tx.savepoint((sp) => fn(sp as Tx));
const t = () => 'T-' + randomUUID().slice(0, 8);

async function invoice(tx: Tx, total: number, due: string) {
  const [o] = await tx<{ id: string }[]>`
    INSERT INTO franchise_orders (tenant_id, number, outlet_id, warehouse_id, status, tax_type, subtotal, tax_total, total, idempotency_key)
    VALUES (current_tenant_id(), ${t()}, ${outlet}, ${warehouse}, 'received', 'intra', ${total}, 0, ${total}, ${randomUUID()}) RETURNING id`;
  const [i] = await tx<{ id: string }[]>`
    INSERT INTO franchise_invoices (tenant_id, number, outlet_id, order_id, invoice_date, due_date, tax_type, subtotal, total)
    VALUES (current_tenant_id(), ${t()}, ${outlet}, ${o.id}, '2026-11-01', ${due}, 'intra', ${total}, ${total}) RETURNING id`;
  return i.id;
}
async function payment(tx: Tx, amount: number, ref: string | null = 'R' + randomUUID().slice(0, 10), method = 'upi') {
  const [p] = await tx<{ id: string }[]>`
    INSERT INTO franchise_payments (tenant_id, number, outlet_id, amount, method, reference, paid_on, idempotency_key)
    VALUES (current_tenant_id(), ${t()}, ${outlet}, ${amount}, ${method}, ${ref}, '2026-11-02', ${randomUUID()}) RETURNING id`;
  return p.id;
}
const status = (tx: Tx, p: string, s: string) => tx`SELECT set_franchise_payment_status(${p}::uuid, ${s}, 'test')`;
const outstanding = async (tx: Tx, inv: string) => Number((await tx`SELECT outstanding FROM franchise_invoice_balances WHERE invoice_id = ${inv}`)[0].outstanding);

describe('Phase 5 outlet dues', () => {
  it('a reported payment settles nothing until Head Office confirms it; then the oldest invoice first', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const newer = await invoice(tx, 300, '2026-11-20'), older = await invoice(tx, 500, '2026-11-10');
      const p = await payment(tx, 600);
      expect(await outstanding(tx, older)).toBe(500);
      await status(tx, p, 'posted');
      expect(await outstanding(tx, older)).toBe(0);
      expect(await outstanding(tx, newer)).toBe(200);
    });
  });

  it('an advance stays unused and settles the next invoice', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const p = await payment(tx, 400);
      await status(tx, p, 'posted');
      const unused = async () => Number((await tx`SELECT unallocated FROM franchise_payment_balances WHERE payment_id = ${p}`)[0].unallocated);
      const before = await unused();
      const inv = await invoice(tx, 250, '2030-01-01');
      await tx`SELECT franchise_auto_allocate(${p}::uuid)`;
      expect(await outstanding(tx, inv)).toBe(0);
      expect(await unused()).toBeCloseTo(before - 250);
    });
  });

  it('a bounced payment undoes its settlements; a rejected one cannot be posted later', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const inv = await invoice(tx, 500, '2026-11-01');
      const p = await payment(tx, 500, 'CHQ' + randomUUID().slice(0, 6), 'cheque');
      await status(tx, p, 'posted');
      expect(await outstanding(tx, inv)).toBe(0);
      await status(tx, p, 'bounced');
      expect(await outstanding(tx, inv)).toBe(500);
      const r = await payment(tx, 10);
      await status(tx, r, 'rejected');
      await expect(fails(tx, (sp) => status(sp, r, 'posted'))).rejects.toThrow(/PAYMENT_STATUS_CHANGE/);
    });
  });

  it('never settles more than an invoice owes, nor from a payment not yet confirmed', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const inv = await invoice(tx, 100, '2026-11-01'), p = await payment(tx, 1000), q = await payment(tx, 1000);
      await expect(fails(tx, (sp) => sp`SELECT franchise_allocate(${inv}::uuid, ${q}::uuid, 50::numeric, NULL)`)).rejects.toThrow(); // q still pending
      await status(tx, p, 'posted'); // settles the open invoices of this outlet, this one included
      expect(await outstanding(tx, inv)).toBe(0);
      await expect(fails(tx, (sp) => sp`SELECT franchise_allocate(${inv}::uuid, ${p}::uuid, 1::numeric, NULL)`)).rejects.toThrow(/OVER_ALLOCATION/);
    });
  });

  it('refuses a second live payment with the same reference', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const ref = 'UTR' + randomUUID().slice(0, 8);
      await payment(tx, 100, ref);
      await expect(fails(tx, (sp) => payment(sp, 100, ref.toLowerCase()))).rejects.toThrow(/franchise_payments_no_duplicate_ref/);
    });
  });

  it('keeps outlet money history insert-only for the app', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const inv = await invoice(tx, 100, '2026-11-01'), p = await payment(tx, 100);
      await expect(fails(tx, (sp) => sp`DELETE FROM franchise_invoices WHERE id = ${inv}`)).rejects.toThrow(/permission denied/);
      await expect(fails(tx, (sp) => sp`UPDATE franchise_payments SET amount = 1 WHERE id = ${p}`)).rejects.toThrow(/permission denied/);
      await expect(fails(tx, (sp) => sp`UPDATE franchise_payments SET status = 'posted' WHERE id = ${p}`)).rejects.toThrow(/permission denied/);
      await expect(fails(tx, (sp) => sp`UPDATE franchise_invoices SET total = 1 WHERE id = ${inv}`)).rejects.toThrow(/permission denied/);
      await expect(fails(tx, (sp) => sp`INSERT INTO franchise_allocations (tenant_id, invoice_id, payment_id, amount) VALUES (current_tenant_id(), ${inv}, ${p}, 1)`))
        .rejects.toThrow(/permission denied/);
    });
  });

  it('shows one business nothing of another', async () => {
    await inTenant(ids.chai, async (tx) => {
      const [r] = await tx`SELECT (SELECT count(*) FROM franchise_orders)::int AS orders, (SELECT count(*) FROM franchise_invoices)::int AS inv,
        (SELECT count(*) FROM franchise_payments)::int AS pays, (SELECT count(*) FROM outlet_ledger)::int AS ledger`;
      expect(r).toEqual({ orders: 0, inv: 0, pays: 0, ledger: 0 });
      const [p] = await owner`SELECT id FROM franchise_payments WHERE tenant_id = ${ids.iscon.tenantId} LIMIT 1`;
      await expect(fails(tx, (sp) => sp`SELECT set_franchise_payment_status(${p.id}::uuid, 'bounced', NULL)`)).rejects.toThrow(/PAYMENT_NOT_FOUND/);
    });
  });

  it('franchise owners cannot see vendor payables', async () => {
    const [r] = await owner`SELECT permissions FROM roles WHERE tenant_id = ${ids.iscon.tenantId} AND code = 'franchise_owner'`;
    expect(r.permissions).not.toContain('payments.view');
    expect(SYSTEM_ROLES.find((x) => x.code === 'franchise_owner')!.permissions).not.toContain('payments.view');
  });
});
