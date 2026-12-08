'use server';
// Vendor payments, allocations to bills, debit/credit notes (with purchase returns) and notifications.
// Allocations go only through the database functions, which lock rows and refuse over-settlement.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { withTenant, type Tx } from '@/lib/db';
import { saveDocument } from '@/lib/documents';
import { UserError } from '@/lib/errors';
import { runAction, type FormState } from '@/lib/forms';
import { createMovement, myLocations, post, stockCatalog } from '@/lib/inventory';
import { can, type Permission } from '@/lib/permissions';
import { visibleTo } from '@/lib/notifications';
import { PAYMENT_METHODS, moneyError, nextNumber, notify, purchaseSettings } from '@/lib/purchasing';
import { requireTenant, type TenantContext } from '@/lib/session';

const money = (label: string) => z.coerce.number({ error: `${label}: enter an amount.` }).positive(`${label} must be more than 0.`).max(1e10, `${label} is too large.`)
  .transform((n) => Math.round(n * 100) / 100);
const optText = (max: number) => z.string().trim().max(max).optional().transform((v) => v || undefined);
const key = z.uuid('Please reload the page and try again.');
const allocLine = z.object({ invoiceId: z.uuid(), amount: money('Amount') });

function parse<T extends z.ZodType>(schema: T, fd: FormData): z.infer<T> {
  const r = schema.safeParse(Object.fromEntries(fd));
  if (!r.success) throw new UserError(r.error.issues[0]?.message ?? 'Please check the form.');
  return r.data;
}
function allocations(fd: FormData) {
  let raw: unknown;
  try { raw = JSON.parse(String(fd.get('allocations') ?? '[]')); } catch { throw new UserError('Could not read the bills. Reload and try again.'); }
  if (!Array.isArray(raw) || raw.length > 200) throw new UserError('Could not read the bills. Reload and try again.');
  return raw.filter((a) => Number(a?.amount) > 0).map((a) => {
    const r = allocLine.safeParse(a);
    if (!r.success) throw new UserError(r.error.issues[0]?.message ?? 'Check the amounts.');
    return r.data;
  });
}
async function gate(...perms: Permission[]) {
  const ctx = await requireTenant(undefined, 'payments');
  if (!perms.some((p) => can(ctx.permissions, p))) throw new UserError('You do not have permission for this.');
  return ctx;
}
function done(path: string): never {
  revalidatePath('/payments', 'layout');
  revalidatePath('/purchases', 'layout');
  revalidatePath('/vendors', 'layout');
  revalidatePath('/dashboard');
  redirect(path);
}
async function allocate(tx: Tx, a: { invoiceId: string; amount: number }, src: { payment?: string; note?: string }, reason?: string) {
  try {
    await tx.savepoint((sp) => sp`SELECT allocate_to_invoice(${a.invoiceId}, ${src.payment ?? null}, ${src.note ?? null}, ${a.amount}::numeric, ${reason ?? null})`);
  } catch (e) {
    const [b] = await tx`SELECT number FROM purchase_invoices WHERE id = ${a.invoiceId}`;
    try { moneyError(e); } catch (m) { throw m instanceof UserError ? new UserError(`${b?.number ?? 'Bill'}: ${m.message}`) : m; }
  }
}

// ---------- record a payment ----------
export async function recordPaymentAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('payments.record');
    const h = parse(z.object({
      key, vendorId: z.uuid('Choose a vendor.'), kind: z.enum(['payment', 'refund']).default('payment'), amount: money('Amount'),
      method: z.enum(Object.keys(PAYMENT_METHODS) as [string, ...string[]], 'Choose how it was paid.'),
      reference: z.string().trim().max(60).optional().transform((v) => v?.toUpperCase() || undefined),
      paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the payment date.'), notes: optText(1000), confirmDuplicate: z.string().optional(),
    }), fd);
    const allocs = h.kind === 'payment' ? allocations(fd) : [];
    if (h.method !== 'cash' && h.kind === 'payment' && !h.reference) throw new UserError('Enter the UTR / cheque / reference number (needed for every non-cash payment).');
    if (h.paidOn > new Date().toISOString().slice(0, 10)) throw new UserError('The payment date cannot be in the future.');
    const allocated = allocs.reduce((s, a) => s + a.amount, 0);
    if (allocated > h.amount + 0.001) throw new UserError('The amounts put against bills add up to more than the payment.');
    if (new Set(allocs.map((a) => a.invoiceId)).size !== allocs.length) throw new UserError('A bill is listed twice.');
    const file = fd.get('proof');

    const res = await withTenant(ctx, async (tx) => {
      const [dup] = await tx`SELECT id FROM vendor_payments WHERE idempotency_key = ${h.key}`;
      if (dup) return { id: dup.id as string };
      const [v] = await tx`SELECT id, name FROM vendors WHERE id = ${h.vendorId}`;
      if (!v) throw new UserError('Choose a vendor.');
      // Duplicate payment guard (edge cases 4/5): the same amount to the same vendor in the last 3 days needs a yes.
      if (!h.confirmDuplicate) {
        const [same] = await tx`SELECT number FROM vendor_payments WHERE vendor_id = ${v.id} AND amount = ${h.amount} AND kind = ${h.kind}
                                AND status IN ('pending_approval','posted') AND paid_on BETWEEN ${h.paidOn}::date - 3 AND ${h.paidOn}::date + 3 LIMIT 1`;
        if (same) return { warn: `${same.number} already pays ₹${h.amount.toLocaleString('en-IN')} to ${v.name} around this date. If this is a separate payment, tick “Yes, this is a different payment” and save again.` };
      }
      const settings = await purchaseSettings(tx);
      const needsApproval = h.kind === 'payment' && h.amount > settings.payment_approval_above && !can(ctx.permissions, 'payments.approve');
      const number = await nextNumber(tx, h.kind === 'refund' ? 'vendor_refund' : 'vendor_payment', h.kind === 'refund' ? 'RFD-' : 'PAY-');
      let p: { id: string };
      try {
        [p] = await tx.savepoint((sp) => sp<{ id: string }[]>`
          INSERT INTO vendor_payments (tenant_id, number, vendor_id, kind, amount, method, reference, paid_on, status, planned_allocations, notes, idempotency_key, created_by)
          VALUES (${ctx.tenantId}, ${number}, ${v.id}, ${h.kind}, ${h.amount}, ${h.method}, ${h.reference ?? null}, ${h.paidOn},
                  ${needsApproval ? 'pending_approval' : 'posted'}, ${needsApproval ? sp.json(allocs) : null}, ${h.notes ?? ''}, ${h.key}, ${ctx.userId})
          RETURNING id`);
      } catch (e) { moneyError(e); }
      if (!needsApproval) for (const a of allocs) await allocate(tx, a, { payment: p.id });
      if (file instanceof File && file.size > 0) {
        const docId = await saveDocument(tx, { tenantId: ctx.tenantId, userId: ctx.userId, entityType: 'vendor_payment', entityId: p.id, label: 'Payment proof', file });
        await tx`UPDATE vendor_payments SET proof_document_id = ${docId} WHERE id = ${p.id}`;
      }
      if (needsApproval) {
        await notify(tx, ctx, { audience: 'payments.approve', kind: 'approval_needed', title: `Payment ${number} needs approval`,
          body: `${v.name} · ₹${h.amount.toLocaleString('en-IN')}`, link: `/payments/${p.id}`, dedupe: `pay:${p.id}:pending` });
      }
      return { id: p.id };
    });
    if ('warn' in res) return { error: res.warn, data: { duplicate: '1' }, values: Object.fromEntries([...fd].filter(([, v]) => typeof v === 'string')) as Record<string, string> };
    done(`/payments/${res.id}?saved=1`);
  });
}

/** Approve (posts the payment and settles the planned bills) or reject. Maker and checker must differ. */
export async function decidePaymentAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('payments.approve');
    const h = parse(z.object({ id: z.uuid(), decision: z.enum(['approved', 'rejected']), note: optText(500) }), fd);
    let skipped = 0;
    await withTenant(ctx, async (tx) => {
      const [p] = await tx`SELECT id, status, created_by, planned_allocations FROM vendor_payments WHERE id = ${h.id}`;
      if (!p || p.status !== 'pending_approval') throw new UserError('This payment is not waiting for approval.');
      if (p.created_by === ctx.userId) throw new UserError('You cannot approve a payment you recorded. Another approver must do it.');
      if (h.decision === 'rejected' && !h.note) throw new UserError('Write why it is rejected.');
      await tx`INSERT INTO approvals (tenant_id, doc_type, doc_id, level, decision, note, decided_by)
               VALUES (${ctx.tenantId}, 'vendor_payment', ${p.id}, 1, ${h.decision}, ${h.note ?? null}, ${ctx.userId})`;
      try {
        await tx.savepoint((sp) => sp`SELECT set_payment_status(${p.id}, ${h.decision === 'approved' ? 'posted' : 'rejected'}, ${h.note ?? null})`);
      } catch (e) { moneyError(e); }
      if (h.decision === 'approved') {
        // Bills may have been paid another way meanwhile: settle what is still open, leave the rest as advance.
        for (const a of (p.planned_allocations ?? []) as { invoiceId: string; amount: number }[]) {
          try { await allocate(tx, a, { payment: p.id }); } catch (e) { if (e instanceof UserError) skipped++; else throw e; }
        }
      }
    });
    done(`/payments/${h.id}${skipped ? '?skipped=' + skipped : ''}`);
  });
}

/** Bounced cheque / reversed payment (edge case: failed payments). Its bill settlements are undone automatically. */
export async function paymentStatusAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('payments.approve', 'payments.record');
    const h = parse(z.object({ id: z.uuid(), status: z.enum(['bounced', 'reversed']), note: z.string().trim().min(3, 'Write what happened.').max(500) }), fd);
    await withTenant(ctx, async (tx) => {
      const [p] = await tx`SELECT id, number, method FROM vendor_payments WHERE id = ${h.id}`;
      if (!p) throw new UserError('Payment not found.');
      if (h.status === 'bounced' && p.method !== 'cheque') throw new UserError('Only a cheque can bounce. Use “Reverse” for other payments.');
      if (h.status === 'reversed' && !can(ctx.permissions, 'payments.approve')) throw new UserError('Reversing a payment needs the “Approve payments” permission.');
      try { await tx.savepoint((sp) => sp`SELECT set_payment_status(${p.id}, ${h.status}, ${h.note})`); } catch (e) { moneyError(e); }
      await notify(tx, ctx, { audience: 'payments.view', kind: `payment_${h.status}`, title: `Payment ${p.number} ${h.status}`, body: h.note,
        link: `/payments/${p.id}`, dedupe: `pay:${p.id}:${h.status}` });
    });
    done(`/payments/${h.id}`);
  });
}

/** Put unused payment / note money (advance) against bills. */
export async function allocateAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('payments.record');
    const h = parse(z.object({ paymentId: z.uuid().optional().or(z.literal('')).transform((v) => v || undefined),
      noteId: z.uuid().optional().or(z.literal('')).transform((v) => v || undefined), back: z.string().regex(/^\/(?!\/)[a-z0-9/-]*$/i) }), fd);
    const allocs = allocations(fd);
    if (!allocs.length) throw new UserError('Enter an amount against at least one bill.');
    await withTenant(ctx, async (tx) => {
      for (const a of allocs) await allocate(tx, a, { payment: h.paymentId, note: h.noteId });
    });
    done(h.back);
  });
}

/** Undo a settlement put on the wrong bill (edge case 15). Both rows stay in the history. */
export async function reverseAllocationAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('payments.record');
    const h = parse(z.object({ allocationId: z.uuid(), note: z.string().trim().min(3, 'Write why it is undone.').max(300), back: z.string().regex(/^\/(?!\/)[a-z0-9/-]*$/i) }), fd);
    await withTenant(ctx, async (tx) => {
      try { await tx.savepoint((sp) => sp`SELECT reverse_allocation(${h.allocationId}, ${h.note})`); } catch (e) { moneyError(e); }
    });
    done(h.back);
  });
}

// ---------- debit / credit notes, purchase returns ----------
const returnLine = z.object({ productId: z.uuid(), unitId: z.uuid(), qty: z.coerce.number().positive('Quantity must be more than 0.').max(1e9) });

export async function createNoteAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('payments.record', 'purchase.approve');
    const h = parse(z.object({ key, vendorId: z.uuid('Choose a vendor.'), kind: z.enum(['debit', 'credit']), amount: money('Amount'),
      reason: z.string().trim().min(3, 'Write the reason.').max(500), vendorNoteNo: optText(40),
      invoiceId: z.uuid().optional().or(z.literal('')).transform((v) => v || undefined),
      receiptId: z.uuid().optional().or(z.literal('')).transform((v) => v || undefined) }), fd);
    let ret: z.infer<typeof returnLine>[] = [];
    try { ret = (JSON.parse(String(fd.get('lines') ?? '[]')) as unknown[]).map((l) => returnLine.parse(l)); } catch { throw new UserError('Check the returned quantities.'); }
    const id = await withTenant(ctx, async (tx) => {
      const [dup] = await tx`SELECT id FROM vendor_notes WHERE idempotency_key = ${h.key}`;
      if (dup) return dup.id as string;
      const [v] = await tx`SELECT id, name FROM vendors WHERE id = ${h.vendorId}`;
      if (!v) throw new UserError('Choose a vendor.');
      let movementId: string | null = null;
      if (ret.length) {
        // Purchase return: the goods leave the receiving warehouse.
        if (!h.receiptId) throw new UserError('Choose the goods receipt the items came on.');
        const [g] = await tx`SELECT g.id, g.number, g.warehouse_id, w.name AS warehouse FROM goods_receipts g JOIN warehouses w ON w.id = g.warehouse_id
                             WHERE g.id = ${h.receiptId} AND g.vendor_id = ${v.id}`;
        if (!g) throw new UserError('That goods receipt is not from this vendor.');
        if (!(await myLocations(tx, ctx)).some((l) => l.type === 'warehouse' && l.id === g.warehouse_id)) throw new UserError('You are not assigned to that warehouse.');
        const cat = await stockCatalog(tx);
        const mv = await createMovement(tx, ctx, { key: h.key, type: 'purchase_return', from: { type: 'warehouse', id: g.warehouse_id }, reason: h.reason, reference: g.number });
        for (const l of ret) {
          const p = cat.find((c) => c.id === l.productId); const u = p?.units.find((x) => x.id === l.unitId);
          if (!p || !u) throw new UserError('One of the returned items is not valid any more. Reload the page.');
          await post(tx, { movementId: mv.id, productId: p.id, productName: p.name, stockUnit: p.stockUnit, loc: { type: 'warehouse', id: g.warehouse_id, name: g.warehouse },
            qty: -l.qty * u.factor, enteredQty: l.qty, enteredUnitId: u.id });
        }
        movementId = mv.id;
      }
      const number = await nextNumber(tx, `vendor_${h.kind}_note`, h.kind === 'debit' ? 'DN-' : 'CN-');
      const [n] = await tx`INSERT INTO vendor_notes (tenant_id, number, vendor_id, kind, amount, reason, vendor_note_no, invoice_id, receipt_id, movement_id, idempotency_key, created_by)
        VALUES (${ctx.tenantId}, ${number}, ${v.id}, ${h.kind}, ${h.amount}, ${h.reason}, ${h.vendorNoteNo ?? null}, ${h.invoiceId ?? null}, ${h.receiptId ?? null}, ${movementId}, ${h.key}, ${ctx.userId})
        RETURNING id`;
      if (h.invoiceId) {
        const [b] = await tx`SELECT outstanding FROM purchase_invoice_balances WHERE invoice_id = ${h.invoiceId}`;
        const amt = Math.min(h.amount, Number(b?.outstanding ?? 0));
        if (amt > 0) await allocate(tx, { invoiceId: h.invoiceId, amount: amt }, { note: n.id }, 'Note against bill');
      }
      return n.id as string;
    });
    revalidatePath('/stock', 'layout');
    done(`/payments/notes/${id}?saved=1`);
  });
}

// ---------- notifications ----------
export async function markNotificationsReadAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant();
    await markAllRead(ctx);
    revalidatePath('/', 'layout');
    return { ok: 'All caught up.' };
  });
}
async function markAllRead(ctx: TenantContext) {
  await withTenant(ctx, (tx) => tx`
    INSERT INTO notification_reads (tenant_id, notification_id, user_id)
    SELECT n.tenant_id, n.id, ${ctx.userId} FROM notifications n
    WHERE ${visibleTo(tx, ctx)}
      AND NOT EXISTS (SELECT 1 FROM notification_reads r WHERE r.notification_id = n.id AND r.user_id = ${ctx.userId})`);
}
