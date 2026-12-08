'use server';
// Purchasing: request → approval → order → approval → goods receipt (quality check, stock in) → vendor bill.
// Every action: permission + warehouse scope, Zod validation, one transaction, idempotency key, totals recomputed here.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { withTenant, type Tx } from '@/lib/db';
import { saveDocument } from '@/lib/documents';
import { UserError } from '@/lib/errors';
import { runAction, type FormState } from '@/lib/forms';
import { batchFor, createMovement, myLocations, post, stockCatalog } from '@/lib/inventory';
import { can, type Permission } from '@/lib/permissions';
import { computeTotals, gstInclusiveNow, moneyError, nextNumber, notify, purchaseSettings, taxTypeFor } from '@/lib/purchasing';
import { warehouseVisible } from '@/lib/scope';
import { requireTenant, type TenantContext } from '@/lib/session';

const MAX_LINES = 200;
const num = (label: string, min = 0) => z.coerce.number({ error: `${label}: enter a number.` }).min(min, `${label} cannot be less than ${min}.`).max(1e9, `${label} is too large.`);
const positive = (label: string) => z.coerce.number({ error: `${label}: enter a number.` }).positive(`${label} must be more than 0.`).max(1e9, `${label} is too large.`);
const optText = (max: number) => z.string().trim().max(max).optional().transform((v) => v || undefined);
const date = (label: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, `Enter ${label}.`);
const optDate = z.string().optional().transform((v) => v || undefined).refine((v) => v === undefined || /^\d{4}-\d{2}-\d{2}$/.test(v), 'Enter a valid date.');
const key = z.uuid('Please reload the page and try again.');

function lines<T extends z.ZodType>(schema: T, fd: FormData, max = MAX_LINES): z.infer<T>[] {
  let raw: unknown;
  try { raw = JSON.parse(String(fd.get('lines') ?? '[]')); } catch { throw new UserError('Could not read the items. Please reload and try again.'); }
  if (!Array.isArray(raw) || raw.length === 0) throw new UserError('Add at least one item.');
  if (raw.length > max) throw new UserError(`Up to ${max} items at a time.`);
  return raw.map((l, i) => {
    const r = schema.safeParse(l);
    if (!r.success) throw new UserError(`Item ${i + 1}: ${r.error.issues[0]?.message ?? 'please check it.'}`);
    return r.data;
  });
}
function parse<T extends z.ZodType>(schema: T, fd: FormData): z.infer<T> {
  const r = schema.safeParse(Object.fromEntries(fd));
  if (!r.success) throw new UserError(r.error.issues[0]?.message ?? 'Please check the form.');
  return r.data;
}
async function gate(...perms: Permission[]) {
  const ctx = await requireTenant(undefined, 'purchases');
  if (!perms.some((p) => can(ctx.permissions, p))) throw new UserError('You do not have permission for this.');
  return ctx;
}
async function myWarehouse(tx: Tx, ctx: TenantContext, id: string) {
  const w = (await myLocations(tx, ctx)).find((l) => l.type === 'warehouse' && l.id === id);
  if (!w) throw new UserError('Choose one of your warehouses.');
  const [row] = await tx<{ id: string; name: string; gstin: string | null; state: string | null }[]>`SELECT id, name, gstin, state FROM warehouses WHERE id = ${id}`;
  return row;
}
async function activeVendor(tx: Tx, id: string) {
  const [v] = await tx<{ id: string; name: string; gstin: string | null; state: string | null; payment_terms_days: number; status: string }[]>`
    SELECT id, name, gstin, state, payment_terms_days, status FROM vendors WHERE id = ${id}`;
  if (!v) throw new UserError('Choose a vendor.');
  if (v.status !== 'active') throw new UserError(`${v.name} is ${v.status}. Activate the vendor first.`);
  return v;
}
function done(path: string): never {
  revalidatePath('/purchases', 'layout');
  revalidatePath('/payments', 'layout');
  revalidatePath('/dashboard');
  redirect(path);
}
/** Unit factor for a product unit, from the stock catalogue. */
function unitOf(cat: Awaited<ReturnType<typeof stockCatalog>>, productId: string, unitId: string) {
  const p = cat.find((c) => c.id === productId);
  if (!p) throw new UserError('One of the items cannot be bought any more. Reload the page.');
  const u = p.units.find((x) => x.id === unitId);
  if (!u) throw new UserError(`${p.name}: choose one of its units.`);
  return { p, u };
}

// ---------- purchase requests ----------
const reqLine = z.object({ productId: z.uuid('Choose an item.'), unitId: z.uuid('Choose a unit.'), qty: positive('Quantity'),
  vendorId: z.uuid().optional().or(z.literal('')).transform((v) => v || undefined), rate: num('Rate').optional() });

export async function createRequestAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('purchase.request');
    const h = parse(z.object({ key, warehouseId: z.uuid('Choose a warehouse.'), neededBy: optDate, notes: optText(1000) }), fd);
    const ls = lines(reqLine, fd);
    const id = await withTenant(ctx, async (tx) => {
      const [dup] = await tx`SELECT id FROM purchase_requests WHERE idempotency_key = ${h.key} AND requested_by = ${ctx.userId}`;
      if (dup) return dup.id as string;
      const w = await myWarehouse(tx, ctx, h.warehouseId);
      const cat = await stockCatalog(tx);
      for (const l of ls) unitOf(cat, l.productId, l.unitId);
      const number = await nextNumber(tx, 'purchase_request', 'PR-');
      const [r] = await tx`INSERT INTO purchase_requests (tenant_id, number, warehouse_id, needed_by, notes, idempotency_key, requested_by)
        VALUES (${ctx.tenantId}, ${number}, ${w.id}, ${h.neededBy ?? null}, ${h.notes ?? ''}, ${h.key}, ${ctx.userId}) RETURNING id`;
      for (const l of ls) {
        await tx`INSERT INTO purchase_request_lines (tenant_id, request_id, product_id, unit_id, qty, vendor_id, est_rate)
          VALUES (${ctx.tenantId}, ${r.id}, ${l.productId}, ${l.unitId}, ${l.qty}, ${l.vendorId ?? null}, ${l.rate ?? null})`;
      }
      await notify(tx, ctx, { audience: 'purchase.approve', kind: 'approval_needed', title: `Purchase request ${number} needs approval`,
        body: `${ls.length} item${ls.length === 1 ? '' : 's'} for ${w.name}`, link: `/purchases/requests/${r.id}`, dedupe: `pr:${r.id}:submitted` });
      return r.id as string;
    });
    done(`/purchases/requests/${id}?saved=1`);
  });
}

export async function decideRequestAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('purchase.approve', 'purchase.request');
    const h = parse(z.object({ id: z.uuid(), decision: z.enum(['approved', 'rejected', 'cancelled']), note: optText(500) }), fd);
    await withTenant(ctx, async (tx) => {
      const [r] = await tx`SELECT id, number, status, requested_by, warehouse_id FROM purchase_requests WHERE id = ${h.id}`;
      if (!r || !(await warehouseVisible(tx, ctx, r.warehouse_id))) throw new UserError('Request not found.');
      if (h.decision === 'cancelled') {
        if (r.requested_by !== ctx.userId && !can(ctx.permissions, 'purchase.approve')) throw new UserError('Only the person who asked, or an approver, can cancel it.');
        if (!['submitted', 'approved'].includes(r.status)) throw new UserError('This request can no longer be cancelled.');
      } else {
        if (!can(ctx.permissions, 'purchase.approve')) throw new UserError('You do not have permission to approve purchases.');
        if (r.requested_by === ctx.userId) throw new UserError('You cannot approve your own request. Another approver must do it.');
        if (r.status !== 'submitted') throw new UserError('This request was already decided.');
        if (h.decision === 'rejected' && !h.note) throw new UserError('Write why it is rejected.');
        await tx`INSERT INTO approvals (tenant_id, doc_type, doc_id, level, decision, note, decided_by)
                 VALUES (${ctx.tenantId}, 'purchase_request', ${r.id}, 1, ${h.decision}, ${h.note ?? null}, ${ctx.userId})`;
      }
      const up = await tx`UPDATE purchase_requests SET status = ${h.decision}, decision_note = ${h.note ?? null}, decided_by = ${ctx.userId}, decided_at = now()
                          WHERE id = ${r.id} AND status = ${r.status} RETURNING id`;
      if (!up.length) throw new UserError('Someone else changed this request. Reload the page.');
    });
    done(`/purchases/requests/${h.id}`);
  });
}

// ---------- purchase orders ----------
const poLine = z.object({ productId: z.uuid('Choose an item.'), unitId: z.uuid('Choose a unit.'), qty: positive('Quantity'),
  rate: num('Rate'), gstRate: z.coerce.number().min(0).max(40, 'GST rate is too high.') });

export async function createOrderAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('purchase.request', 'purchase.approve');
    const h = parse(z.object({ key, vendorId: z.uuid('Choose a vendor.'), warehouseId: z.uuid('Choose a warehouse.'), expectedDate: optDate,
      requestId: z.uuid().optional().or(z.literal('')).transform((v) => v || undefined), notes: optText(1000) }), fd);
    const ls = lines(poLine, fd);
    const id = await withTenant(ctx, async (tx) => {
      const [dup] = await tx`SELECT id FROM purchase_orders WHERE idempotency_key = ${h.key} AND created_by = ${ctx.userId}`;
      if (dup) return dup.id as string;
      const v = await activeVendor(tx, h.vendorId);
      const w = await myWarehouse(tx, ctx, h.warehouseId);
      const cat = await stockCatalog(tx);
      const resolved = ls.map((l) => ({ ...l, ...unitOf(cat, l.productId, l.unitId) }));
      const taxType = taxTypeFor(v, w);
      const inclusive = await gstInclusiveNow(tx, 'purchase');
      const t = computeTotals(ls, taxType, 0, 0, inclusive);
      const settings = await purchaseSettings(tx);
      let request: { id: string; number: string; decided_by: string } | undefined;
      if (h.requestId) {
        [request] = await tx<{ id: string; number: string; decided_by: string }[]>`SELECT id, number, decided_by FROM purchase_requests WHERE id = ${h.requestId} AND status IN ('approved','ordered') FOR UPDATE`;
        if (!request) throw new UserError('The purchase request is not approved.');
      }
      // The request's approval only covers what it asked for: every line must be a requested item, in the same unit,
      // within the quantity not yet on another (live) order of the same request. Anything else waits for an approver.
      let covered = false;
      if (request) {
        const left = await tx<{ product_id: string; unit_id: string; left: string }[]>`
          SELECT r.product_id, r.unit_id, r.qty - coalesce((SELECT sum(ol.qty) FROM purchase_order_lines ol JOIN purchase_orders po ON po.id = ol.order_id
            WHERE po.request_id = r.request_id AND po.status NOT IN ('cancelled','rejected') AND ol.product_id = r.product_id AND ol.unit_id = r.unit_id), 0) AS left
          FROM purchase_request_lines r WHERE r.request_id = ${request.id}`;
        const room = new Map(left.map((r) => [`${r.product_id}:${r.unit_id}`, Number(r.left)]));
        covered = ls.every((l) => {
          const k = `${l.productId}:${l.unitId}`, rest = room.get(k) ?? 0;
          room.set(k, rest - l.qty);
          return l.qty <= rest + 1e-9;
        });
      }
      // A covered request already carries the first approval; big orders still need a second approver.
      const approvalsNeeded = t.total > settings.po_second_approval_above ? 2 : 1;
      const status = covered && approvalsNeeded === 1 ? 'approved' : 'pending_approval';
      const number = await nextNumber(tx, 'purchase_order', 'PO-');
      const [o] = await tx`INSERT INTO purchase_orders (tenant_id, number, vendor_id, warehouse_id, request_id, status, expected_date, payment_terms_days,
          tax_type, subtotal, tax_total, total, approvals_needed, notes, idempotency_key, created_by, prices_include_gst)
        VALUES (${ctx.tenantId}, ${number}, ${v.id}, ${w.id}, ${request?.id ?? null}, ${status}, ${h.expectedDate ?? null}, ${v.payment_terms_days},
          ${taxType}, ${t.subtotal}, ${t.tax}, ${t.total}, ${approvalsNeeded}, ${h.notes ?? ''}, ${h.key}, ${ctx.userId}, ${inclusive}) RETURNING id`;
      let n = 0;
      for (const l of resolved) {
        await tx`INSERT INTO purchase_order_lines (tenant_id, order_id, line_no, product_id, unit_id, factor, qty, rate, gst_rate)
          VALUES (${ctx.tenantId}, ${o.id}, ${++n}, ${l.productId}, ${l.unitId}, ${l.u.factor}, ${l.qty}, ${l.rate}, ${l.gstRate})`;
      }
      if (request && covered) {
        await tx`INSERT INTO approvals (tenant_id, doc_type, doc_id, level, decision, note, decided_by)
                 VALUES (${ctx.tenantId}, 'purchase_order', ${o.id}, 1, 'approved', ${'Approved on request ' + request.number}, ${request.decided_by})`;
      }
      if (request) await tx`UPDATE purchase_requests SET status = 'ordered' WHERE id = ${request.id} AND status = 'approved'`;
      if (status === 'pending_approval') {
        await notify(tx, ctx, { audience: 'purchase.approve', kind: 'approval_needed', title: `Purchase order ${number} needs approval`,
          body: `${v.name} · ₹${t.total.toLocaleString('en-IN')}`, link: `/purchases/orders/${o.id}`, dedupe: `po:${o.id}:pending` });
      }
      return o.id as string;
    });
    done(`/purchases/orders/${id}?saved=1`);
  });
}

export async function decideOrderAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('purchase.approve');
    const h = parse(z.object({ id: z.uuid(), decision: z.enum(['approved', 'rejected']), note: optText(500) }), fd);
    await withTenant(ctx, async (tx) => {
      const [o] = await tx`SELECT id, number, status, created_by, approvals_needed, warehouse_id FROM purchase_orders WHERE id = ${h.id}`;
      if (!o || !(await warehouseVisible(tx, ctx, o.warehouse_id))) throw new UserError('Order not found.');
      if (o.status !== 'pending_approval') throw new UserError('This order is not waiting for approval.');
      if (o.created_by === ctx.userId) throw new UserError('You cannot approve an order you created. Another approver must do it.');
      if (h.decision === 'rejected' && !h.note) throw new UserError('Write why it is rejected.');
      const prior = await tx<{ level: number; decided_by: string }[]>`SELECT level, decided_by FROM approvals WHERE doc_type = 'purchase_order' AND doc_id = ${o.id} ORDER BY level`;
      if (prior.some((p) => p.decided_by === ctx.userId)) throw new UserError('You already approved this order. The second approval must come from someone else.');
      const level = prior.length + 1;
      await tx`INSERT INTO approvals (tenant_id, doc_type, doc_id, level, decision, note, decided_by)
               VALUES (${ctx.tenantId}, 'purchase_order', ${o.id}, ${level}, ${h.decision}, ${h.note ?? null}, ${ctx.userId})`;
      const next = h.decision === 'rejected' ? 'rejected' : level >= o.approvals_needed ? 'approved' : 'pending_approval';
      if (next !== o.status) await tx`UPDATE purchase_orders SET status = ${next}, status_note = ${h.note ?? null} WHERE id = ${o.id} AND status = 'pending_approval'`;
      if (next === 'pending_approval') {
        await notify(tx, ctx, { audience: 'purchase.approve', kind: 'approval_needed', title: `${o.number} needs a second approval`,
          link: `/purchases/orders/${o.id}`, dedupe: `po:${o.id}:level2` });
      }
    });
    done(`/purchases/orders/${h.id}`);
  });
}

/** Send to vendor, record the vendor's confirmation, or cancel / close the open quantity (edge case 7). */
export async function orderStatusAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('purchase.request', 'purchase.approve');
    const h = parse(z.object({ id: z.uuid(), op: z.enum(['send', 'confirm', 'cancel']), vendorRef: optText(60), note: optText(500) }), fd);
    await withTenant(ctx, async (tx) => {
      const [o] = await tx`SELECT id, status, warehouse_id FROM purchase_orders WHERE id = ${h.id}`;
      if (!o || !(await warehouseVisible(tx, ctx, o.warehouse_id))) throw new UserError('Order not found.');
      if (h.op === 'send') {
        if (o.status !== 'approved') throw new UserError('Only an approved order can be sent.');
        await tx`UPDATE purchase_orders SET status = 'sent' WHERE id = ${o.id} AND status = 'approved'`;
      } else if (h.op === 'confirm') {
        if (!['approved', 'sent', 'partly_received'].includes(o.status)) throw new UserError('This order cannot be confirmed now.');
        await tx`UPDATE purchase_orders SET vendor_ref = ${h.vendorRef ?? null}, confirmed_at = now(),
                 status = CASE WHEN status = 'approved' THEN 'sent' ELSE status END WHERE id = ${o.id}`;
      } else {
        if (!h.note) throw new UserError('Write why the order is cancelled.');
        if (!['pending_approval', 'approved', 'sent', 'partly_received'].includes(o.status)) throw new UserError('This order cannot be cancelled now.');
        // Only the quantity still open is cancelled; anything received stays received (and stays in stock).
        await tx`UPDATE purchase_order_lines l SET cancelled_qty = l.qty - coalesce((SELECT sum(g.accepted_qty) FROM goods_receipt_lines g WHERE g.order_line_id = l.id), 0)
                 WHERE l.order_id = ${o.id}`;
        const [{ received }] = await tx`SELECT EXISTS (SELECT 1 FROM goods_receipts WHERE order_id = ${o.id}) AS received`;
        await tx`UPDATE purchase_orders SET status = ${received ? 'closed' : 'cancelled'}, status_note = ${h.note} WHERE id = ${o.id}`;
      }
    });
    done(`/purchases/orders/${h.id}`);
  });
}

// ---------- goods receipt (GRN) with quality check ----------
const grnLine = z.object({ orderLineId: z.uuid(), received: num('Received'), rejected: num('Rejected'),
  rejectReason: optText(200), batchNo: z.string().trim().max(40).optional().transform((v) => v?.toUpperCase() || undefined)
    .refine((v) => v === undefined || /^[A-Z0-9][A-Z0-9/_.-]{0,39}$/.test(v), 'Batch: letters, numbers, / - _ . only.'),
  expiryDate: optDate });

export async function receiveAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('purchase.receive');
    const h = parse(z.object({ key, orderId: z.uuid(), receivedOn: date('the date received'), challanNo: optText(60), vehicleNo: optText(20), notes: optText(1000) }), fd);
    const ls = lines(grnLine, fd).filter((l) => l.received > 0);
    if (!ls.length) throw new UserError('Enter the received quantity for at least one item.');
    if (h.receivedOn > new Date().toISOString().slice(0, 10)) throw new UserError('The received date cannot be in the future.');
    const id = await withTenant(ctx, async (tx) => {
      const [dup] = await tx`SELECT id FROM goods_receipts WHERE idempotency_key = ${h.key} AND created_by = ${ctx.userId}`;
      if (dup) return dup.id as string;
      const [o] = await tx`SELECT o.id, o.number, o.status, o.vendor_id, o.warehouse_id, o.prices_include_gst, w.name AS warehouse FROM purchase_orders o JOIN warehouses w ON w.id = o.warehouse_id WHERE o.id = ${h.orderId} FOR UPDATE OF o`;
      if (!o) throw new UserError('Order not found.');
      if (!['approved', 'sent', 'partly_received'].includes(o.status)) throw new UserError('Goods can be received only on an approved, open order.');
      await myWarehouse(tx, ctx, o.warehouse_id);
      const settings = await purchaseSettings(tx);
      const open = await tx<{ id: string; product_id: string; name: string; unit: string; factor: string; rate: string; gst_rate: string; open: string; track_batches: boolean; track_expiry: boolean; stock_unit: string }[]>`
        SELECT l.id, l.product_id, p.name, u.name AS unit, l.factor, l.rate, l.gst_rate, p.track_batches, p.track_expiry, su.code AS stock_unit,
               l.qty - l.cancelled_qty - coalesce((SELECT sum(g.accepted_qty) FROM goods_receipt_lines g WHERE g.order_line_id = l.id), 0) AS open
        FROM purchase_order_lines l JOIN products p ON p.id = l.product_id JOIN units u ON u.id = l.unit_id JOIN units su ON su.id = p.stock_unit_id
        WHERE l.order_id = ${o.id}`;
      const number = await nextNumber(tx, 'goods_receipt', 'GRN-');
      const mv = await createMovement(tx, ctx, { key: h.key, type: 'grn', number, to: { type: 'warehouse', id: o.warehouse_id },
        reference: h.challanNo, notes: `Against ${o.number}` });
      const [g] = await tx`INSERT INTO goods_receipts (tenant_id, number, order_id, vendor_id, warehouse_id, received_on, challan_no, vehicle_no, notes, movement_id, idempotency_key, created_by)
        VALUES (${ctx.tenantId}, ${number}, ${o.id}, ${o.vendor_id}, ${o.warehouse_id}, ${h.receivedOn}, ${h.challanNo ?? null}, ${h.vehicleNo ?? null}, ${h.notes ?? ''}, ${mv.id}, ${h.key}, ${ctx.userId})
        RETURNING id`;
      for (const l of ls) {
        const ol = open.find((x) => x.id === l.orderLineId);
        if (!ol) throw new UserError('An item is not on this order. Reload the page.');
        if (l.rejected > l.received) throw new UserError(`${ol.name}: rejected cannot be more than received.`);
        const accepted = Number((l.received - l.rejected).toFixed(4));
        if (l.rejected > 0 && !l.rejectReason) throw new UserError(`${ol.name}: choose why ${l.rejected} ${ol.unit} were rejected.`);
        // Over-delivery: only the ordered quantity (plus the allowed tolerance) is accepted; reject the extra.
        const limit = Number(ol.open) * (1 + settings.over_receipt_percent / 100);
        if (accepted > limit + 1e-9) {
          throw new UserError(`${ol.name}: only ${Number(ol.open)} ${ol.unit} are still open on this order. Reject the extra as "Extra quantity", or raise a new order.`);
        }
        if (accepted > 0 && ol.track_expiry && !l.expiryDate) throw new UserError(`${ol.name}: enter the expiry date.`);
        await tx`INSERT INTO goods_receipt_lines (tenant_id, receipt_id, order_line_id, product_id, received_qty, accepted_qty, rejected_qty, reject_reason, batch_no, expiry_date)
          VALUES (${ctx.tenantId}, ${g.id}, ${ol.id}, ${ol.product_id}, ${l.received}, ${accepted}, ${l.rejected}, ${l.rejected > 0 ? l.rejectReason! : null}, ${l.batchNo ?? null}, ${l.expiryDate ?? null})`;
        if (accepted > 0) {
          const batchId = ol.track_batches ? await batchFor(tx, ctx, ol.product_id, l.batchNo ?? number, l.expiryDate) : null;
          const factor = Number(ol.factor);
          // Stock is valued before GST (input tax is claimed back), also when the order's rates include GST.
          const rate = o.prices_include_gst ? Number(ol.rate) * 100 / (100 + Number(ol.gst_rate)) : Number(ol.rate);
          await post(tx, { movementId: mv.id, productId: ol.product_id, productName: ol.name, stockUnit: ol.stock_unit, loc: { type: 'warehouse', id: o.warehouse_id, name: o.warehouse },
            qty: accepted * factor, unitCost: rate / factor, batchId, enteredQty: accepted });
        }
      }
      const [{ left }] = await tx`SELECT coalesce(sum(greatest(l.qty - l.cancelled_qty - coalesce((SELECT sum(g.accepted_qty) FROM goods_receipt_lines g WHERE g.order_line_id = l.id), 0), 0)), 0) AS left
                                  FROM purchase_order_lines l WHERE l.order_id = ${o.id}`;
      await tx`UPDATE purchase_orders SET status = ${Number(left) > 0 ? 'partly_received' : 'received'} WHERE id = ${o.id}`;
      return g.id as string;
    });
    revalidatePath('/stock', 'layout');
    done(`/purchases/receipts/${id}?saved=1`);
  });
}

// ---------- vendor bills ----------
const billLine = z.object({ orderLineId: z.uuid().optional().or(z.literal('')).transform((v) => v || undefined),
  productId: z.uuid().optional().or(z.literal('')).transform((v) => v || undefined), unitId: z.uuid().optional().or(z.literal('')).transform((v) => v || undefined),
  description: z.string().trim().min(1, 'Describe the item.').max(200), qty: positive('Quantity'), rate: num('Rate'),
  gstRate: z.coerce.number().min(0).max(40, 'GST rate is too high.') });

export async function createBillAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('payments.record', 'purchase.approve');
    const h = parse(z.object({ key, vendorId: z.uuid('Choose a vendor.'), orderId: z.uuid().optional().or(z.literal('')).transform((v) => v || undefined),
      vendorInvoiceNo: z.string().trim().min(1, 'Enter the vendor’s bill number.').max(40), invoiceDate: date('the bill date'), dueDate: optDate,
      otherCharges: num('Other charges').default(0), roundOff: z.coerce.number().min(-1, 'Round off must be between −1 and 1.').max(1, 'Round off must be between −1 and 1.').default(0),
      taxType: z.enum(['intra', 'inter']).optional(), notes: optText(1000) }), fd);
    const ls = lines(billLine, fd);
    const file = fd.get('file');
    if (h.invoiceDate > new Date().toISOString().slice(0, 10)) throw new UserError('The bill date cannot be in the future.');
    const id = await withTenant(ctx, async (tx) => {
      const [dup] = await tx`SELECT id FROM purchase_invoices WHERE idempotency_key = ${h.key} AND created_by = ${ctx.userId}`;
      if (dup) return dup.id as string;
      const v = await activeVendor(tx, h.vendorId);
      let taxType = h.taxType ?? 'intra';
      // A bill against an order uses the order's GST mode (its rates are prefilled from the order); otherwise the current setting.
      let inclusive: boolean;
      if (h.orderId) {
        const [o] = await tx`SELECT id, vendor_id, tax_type, prices_include_gst FROM purchase_orders WHERE id = ${h.orderId}`;
        if (!o || o.vendor_id !== v.id) throw new UserError('The purchase order belongs to another vendor.');
        taxType = o.tax_type;
        inclusive = o.prices_include_gst;
      } else inclusive = await gstInclusiveNow(tx, 'purchase');
      const due = h.dueDate ?? new Date(new Date(h.invoiceDate).getTime() + v.payment_terms_days * 86_400_000).toISOString().slice(0, 10);
      if (due < h.invoiceDate) throw new UserError('The due date cannot be before the bill date.');
      const t = computeTotals(ls, taxType, h.otherCharges, h.roundOff, inclusive);
      if (t.total <= 0) throw new UserError('The bill total must be more than 0.');
      const number = await nextNumber(tx, 'purchase_invoice', 'BILL-');
      let row: { id: string };
      try {
        [row] = await tx.savepoint((sp) => sp<{ id: string }[]>`INSERT INTO purchase_invoices (tenant_id, number, vendor_id, order_id, vendor_invoice_no, invoice_date, due_date, tax_type,
            subtotal, cgst, sgst, igst, other_charges, round_off, total, notes, idempotency_key, created_by, prices_include_gst)
          VALUES (${ctx.tenantId}, ${number}, ${v.id}, ${h.orderId ?? null}, ${h.vendorInvoiceNo}, ${h.invoiceDate}, ${due}, ${taxType},
            ${t.subtotal}, ${t.cgst}, ${t.sgst}, ${t.igst}, ${h.otherCharges}, ${h.roundOff}, ${t.total}, ${h.notes ?? ''}, ${h.key}, ${ctx.userId}, ${inclusive}) RETURNING id`);
      } catch (e) { moneyError(e); }
      for (const [i, l] of ls.entries()) {
        await tx`INSERT INTO purchase_invoice_lines (tenant_id, invoice_id, order_line_id, product_id, description, qty, unit_id, rate, gst_rate, taxable, tax)
          VALUES (${ctx.tenantId}, ${row.id}, ${l.orderLineId ?? null}, ${l.productId ?? null}, ${l.description}, ${l.qty}, ${l.unitId ?? null}, ${l.rate}, ${l.gstRate}, ${t.rows[i].taxable}, ${t.rows[i].tax})`;
      }
      if (file instanceof File && file.size > 0) {
        const docId = await saveDocument(tx, { tenantId: ctx.tenantId, userId: ctx.userId, entityType: 'purchase_invoice', entityId: row.id, label: 'Vendor bill', file });
        await tx`UPDATE purchase_invoices SET document_id = ${docId} WHERE id = ${row.id}`;
      }
      return row.id;
    });
    done(`/purchases/bills/${id}?saved=1`);
  });
}

export async function billStatusAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('payments.record', 'purchase.approve');
    const h = parse(z.object({ id: z.uuid(), op: z.enum(['dispute', 'resolve', 'cancel']), note: optText(500) }), fd);
    await withTenant(ctx, async (tx) => {
      const [b] = await tx`SELECT i.id, i.status, x.settled FROM purchase_invoices i JOIN purchase_invoice_balances x ON x.invoice_id = i.id WHERE i.id = ${h.id}`;
      if (!b) throw new UserError('Bill not found.');
      if (b.status === 'cancelled') throw new UserError('This bill is cancelled.');
      if (h.op !== 'resolve' && !h.note) throw new UserError(h.op === 'dispute' ? 'Write what is disputed.' : 'Write why the bill is cancelled.');
      if (h.op === 'cancel' && Number(b.settled) !== 0) throw new UserError('Payments are settled against this bill. Undo those first, then cancel.');
      const status = h.op === 'dispute' ? 'disputed' : h.op === 'resolve' ? 'open' : 'cancelled';
      await tx`UPDATE purchase_invoices SET status = ${status}, status_note = ${h.note ?? null} WHERE id = ${b.id}`;
    });
    done(`/purchases/bills/${h.id}`);
  });
}

// ---------- settings ----------
export async function savePurchaseSettingsAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('settings.manage');
    const s = parse(z.object({ po_second_approval_above: num('Second approval above'), payment_approval_above: num('Payment approval above'),
      reminder_before_days: z.coerce.number().int().min(0).max(30), overdue_repeat_days: z.coerce.number().int().min(1).max(30),
      over_receipt_percent: z.coerce.number().min(0).max(50), franchise_markup_percent: z.coerce.number().min(0).max(200),
      order_auto_approve_below: num('Auto-approve orders below'),
      gst_price_mode: z.enum(['standard', 'inclusive', 'exclusive'], 'Choose how prices are entered.').default('standard') }), fd);
    await withTenant(ctx, (tx) => tx`
      INSERT INTO purchase_settings (tenant_id, po_second_approval_above, payment_approval_above, reminder_before_days, overdue_repeat_days, over_receipt_percent,
                                     franchise_markup_percent, order_auto_approve_below, gst_price_mode)
      VALUES (${ctx.tenantId}, ${s.po_second_approval_above}, ${s.payment_approval_above}, ${s.reminder_before_days}, ${s.overdue_repeat_days}, ${s.over_receipt_percent},
              ${s.franchise_markup_percent}, ${s.order_auto_approve_below}, ${s.gst_price_mode})
      ON CONFLICT (tenant_id) DO UPDATE SET po_second_approval_above = EXCLUDED.po_second_approval_above, payment_approval_above = EXCLUDED.payment_approval_above,
        reminder_before_days = EXCLUDED.reminder_before_days, overdue_repeat_days = EXCLUDED.overdue_repeat_days, over_receipt_percent = EXCLUDED.over_receipt_percent,
        franchise_markup_percent = EXCLUDED.franchise_markup_percent, order_auto_approve_below = EXCLUDED.order_auto_approve_below,
        gst_price_mode = EXCLUDED.gst_price_mode, updated_at = now()`);
    revalidatePath('/settings');
    return { ok: 'Settings saved.' };
  });
}
