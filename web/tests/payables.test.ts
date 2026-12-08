// Phase 4 money rules in the database: no duplicate bills or payment references, no over-settling,
// bounces undo settlements, insert-only history, tenant isolation, ledger maths and reminder dedupe.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type Tx } from '../src/lib/db';
import { closeAll, demoIds, owner } from './helpers';

let ids: Awaited<ReturnType<typeof demoIds>>;
let vendor: string;
beforeAll(async () => {
  ids = await demoIds();
  [{ id: vendor }] = await owner`SELECT id FROM vendors WHERE tenant_id = ${ids.iscon.tenantId} AND name = 'Sardar Dairy Products'`;
});
afterAll(closeAll);

const ROLLBACK = new Error('rollback');
const inTenant = (ctx: { tenantId: string; userId: string }, fn: (tx: Tx) => Promise<unknown>) =>
  withTenant(ctx, async (tx) => { await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
const fails = (tx: Tx, fn: (sp: Tx) => Promise<unknown>) => tx.savepoint((sp) => fn(sp as Tx));

async function bill(tx: Tx, total: number, o: { no?: string; date?: string; due?: string } = {}) {
  const [b] = await tx<{ id: string }[]>`
    INSERT INTO purchase_invoices (tenant_id, number, vendor_id, vendor_invoice_no, invoice_date, due_date, tax_type, subtotal, total, idempotency_key)
    VALUES (current_tenant_id(), ${'T-' + randomUUID().slice(0, 8)}, ${vendor}, ${o.no ?? 'T' + randomUUID().slice(0, 8)}, ${o.date ?? '2026-11-01'},
            ${o.due ?? o.date ?? '2026-11-01'}, 'intra', ${total}, ${total}, ${randomUUID()}) RETURNING id`;
  return b.id;
}
async function payment(tx: Tx, amount: number, ref: string | null = 'R' + randomUUID().slice(0, 10), method = 'neft') {
  const [p] = await tx<{ id: string }[]>`
    INSERT INTO vendor_payments (tenant_id, number, vendor_id, amount, method, reference, paid_on, idempotency_key)
    VALUES (current_tenant_id(), ${'T-' + randomUUID().slice(0, 8)}, ${vendor}, ${amount}, ${method}, ${ref}, '2026-11-02', ${randomUUID()}) RETURNING id`;
  return p.id;
}
const allocate = (tx: Tx, inv: string, pay: string, amount: number) => tx`SELECT allocate_to_invoice(${inv}::uuid, ${pay}::uuid, NULL::uuid, ${amount}::numeric, NULL)`;
const outstanding = async (tx: Tx, inv: string) => Number((await tx`SELECT outstanding FROM purchase_invoice_balances WHERE invoice_id = ${inv}`)[0].outstanding);

describe('Phase 4 payables', () => {
  it('refuses the same vendor bill number twice in a financial year (spaces, case and symbols ignored)', async () => {
    await inTenant(ids.iscon, async (tx) => {
      await bill(tx, 100, { no: 'SD/77-a', date: '2026-05-01' });
      await expect(fails(tx, (sp) => bill(sp, 100, { no: 'sd 77a', date: '2027-03-31' }))).rejects.toThrow(/purchase_invoices_no_duplicate/);
      await bill(tx, 100, { no: 'SD/77-a', date: '2027-04-01' }); // next financial year: allowed
    });
  });

  it('never settles more than a bill owes or a payment holds', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const b = await bill(tx, 1000), p = await payment(tx, 700);
      await allocate(tx, b, p, 600);
      await expect(fails(tx, (sp) => allocate(sp, b, p, 200))).rejects.toThrow(/OVER_ALLOCATION_SOURCE/);
      const p2 = await payment(tx, 5000);
      await expect(fails(tx, (sp) => allocate(sp, b, p2, 401))).rejects.toThrow(/OVER_ALLOCATION_INVOICE/);
      await allocate(tx, b, p2, 400);
      expect(await outstanding(tx, b)).toBe(0);
    });
  });

  it('a bounced payment undoes its settlements and the bill is due again', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const b = await bill(tx, 500), p = await payment(tx, 500, 'CHQ' + randomUUID().slice(0, 6), 'cheque');
      await allocate(tx, b, p, 500);
      expect(await outstanding(tx, b)).toBe(0);
      await tx`SELECT set_payment_status(${p}::uuid, 'bounced', 'Insufficient funds')`;
      expect(await outstanding(tx, b)).toBe(500);
      const rows = await tx`SELECT amount::float FROM payment_allocations WHERE payment_id = ${p} ORDER BY created_at, amount DESC`;
      expect(rows.map((r) => r.amount)).toEqual([500, -500]);
      await expect(fails(tx, (sp) => sp`SELECT set_payment_status(${p}::uuid, 'posted', NULL)`)).rejects.toThrow(/PAYMENT_STATUS_CHANGE/);
    });
  });

  it('refuses a second live payment with the same reference, allows it after a bounce', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const ref = 'UTR' + randomUUID().slice(0, 8);
      const p = await payment(tx, 100, ref);
      await expect(fails(tx, (sp) => payment(sp, 100, ref.toLowerCase()))).rejects.toThrow(/vendor_payments_no_duplicate_ref/);
      await tx`SELECT set_payment_status(${p}::uuid, 'bounced', NULL)`;
      await payment(tx, 100, ref);
    });
  });

  it('keeps money history insert-only for the app', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const b = await bill(tx, 100), p = await payment(tx, 100);
      await allocate(tx, b, p, 100);
      await expect(fails(tx, (sp) => sp`DELETE FROM purchase_invoices WHERE id = ${b}`)).rejects.toThrow(/permission denied/);
      await expect(fails(tx, (sp) => sp`DELETE FROM payment_allocations WHERE payment_id = ${p}`)).rejects.toThrow(/permission denied/);
      await expect(fails(tx, (sp) => sp`UPDATE vendor_payments SET amount = 1 WHERE id = ${p}`)).rejects.toThrow(/permission denied/);
      await expect(fails(tx, (sp) => sp`UPDATE purchase_invoices SET total = 1 WHERE id = ${b}`)).rejects.toThrow(/permission denied/);
      await expect(fails(tx, (sp) => sp`INSERT INTO payment_allocations (tenant_id, invoice_id, payment_id, amount) VALUES (current_tenant_id(), ${b}, ${p}, 1)`))
        .rejects.toThrow(/permission denied/);
    });
  });

  it('shows one business nothing of another', async () => {
    await inTenant(ids.chai, async (tx) => {
      const [r] = await tx`SELECT (SELECT count(*) FROM purchase_invoices)::int AS bills, (SELECT count(*) FROM vendor_payments)::int AS pays,
        (SELECT count(*) FROM vendor_ledger)::int AS ledger, (SELECT count(*) FROM notifications)::int AS notes`;
      expect(r).toEqual({ bills: 0, pays: 0, ledger: expect.any(Number), notes: 0 });
      const [i] = await owner`SELECT id FROM purchase_invoices WHERE tenant_id = ${ids.iscon.tenantId} LIMIT 1`;
      await expect(fails(tx, (sp) => sp`SELECT allocate_to_invoice(${i.id}::uuid, NULL::uuid, NULL::uuid, 1::numeric, NULL)`)).rejects.toThrow();
    });
  });

  it('ledger balance = opening + bills − payments − notes, bounces add back', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const sum = async () => Number((await tx`SELECT coalesce(sum(amount), 0) AS s FROM vendor_ledger WHERE vendor_id = ${vendor}`)[0].s);
      const start = await sum();
      await bill(tx, 1000);
      const p = await payment(tx, 300);
      await tx`INSERT INTO vendor_notes (tenant_id, number, vendor_id, kind, amount, reason, idempotency_key)
               VALUES (current_tenant_id(), ${'T-' + randomUUID().slice(0, 8)}, ${vendor}, 'debit', 50, 'Short weight', ${randomUUID()})`;
      expect(await sum()).toBeCloseTo(start + 650);
      await tx`SELECT set_payment_status(${p}::uuid, 'bounced', NULL)`;
      expect(await sum()).toBeCloseTo(start + 950);
    });
  });

  it('reminders: one per bill, stage and day, however often the job runs', async () => {
    await owner.begin(async (tx) => { // owner: platform role may only run the job, not write bills
      const [b] = await tx<{ id: string }[]>`
        INSERT INTO purchase_invoices (tenant_id, number, vendor_id, vendor_invoice_no, invoice_date, due_date, tax_type, subtotal, total, idempotency_key)
        VALUES (${ids.iscon.tenantId}, ${'T-' + randomUUID().slice(0, 8)}, ${vendor}, ${'T' + randomUUID().slice(0, 8)}, '2030-01-01', '2030-01-10', 'intra', 10, 10, ${randomUUID()})
        RETURNING id`;
      const run = async (d: string) => Number((await tx`SELECT generate_payment_reminders(${d}::date) AS n`)[0].n);
      expect(await run('2030-01-07')).toBeGreaterThanOrEqual(1); // 3 days before
      expect(await run('2030-01-07')).toBe(0);                   // same day again: nothing new
      await run('2030-01-10'); await run('2030-01-11');
      const kinds = await tx`SELECT kind FROM notifications WHERE link = ${'/purchases/bills/' + b.id} ORDER BY created_at, kind`;
      expect(kinds.map((k) => k.kind).sort()).toEqual(['vendor_due_today', 'vendor_overdue', 'vendor_upcoming']);
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
  });
});
