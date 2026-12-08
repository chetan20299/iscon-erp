'use server';
// Franchise ordering: outlet orders → approval (credit check) → warehouse dispatch (stock out, first expiry first)
// → outlet receipt (good qty into outlet stock, short/damaged recorded) → franchise invoice → payment → settlement.
// Every action: permission + outlet/warehouse scope, Zod validation, one transaction, idempotency, totals recomputed here.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { withTenant, type Tx } from '@/lib/db';
import { saveDocument } from '@/lib/documents';
import { UserError } from '@/lib/errors';
import { creditProblem, orderCatalog, outletDues } from '@/lib/franchise';
import { runAction, type FormState } from '@/lib/forms';
import { createMovement, myLocations, post } from '@/lib/inventory';
import { can, type Permission } from '@/lib/permissions';
import { PAYMENT_METHODS, computeTotals, gstInclusiveNow, moneyError, nextNumber, notify, purchaseSettings, taxTypeFor } from '@/lib/purchasing';
import { outletVisible } from '@/lib/scope';
import { requireTenant, type TenantContext } from '@/lib/session';

const qty = (label: string) => z.coerce.number({ error: `${label}: enter a number.` }).min(0, `${label} cannot be negative.`).max(1e7, `${label} is too large.`);
const money = (label: string) => z.coerce.number({ error: `${label}: enter an amount.` }).positive(`${label} must be more than 0.`).max(1e10, `${label} is too large.`)
  .transform((n) => Math.round(n * 100) / 100);
const optText = (max: number) => z.string().trim().max(max).optional().transform((v) => v || undefined);
const key = z.uuid('Please reload the page and try again.');
const inr = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

function parse<T extends z.ZodType>(schema: T, fd: FormData): z.infer<T> {
  const r = schema.safeParse(Object.fromEntries(fd));
  if (!r.success) throw new UserError(r.error.issues[0]?.message ?? 'Please check the form.');
  return r.data;
}
function lines<T extends z.ZodType>(schema: T, fd: FormData): z.infer<T>[] {
  let raw: unknown;
  try { raw = JSON.parse(String(fd.get('lines') ?? '[]')); } catch { throw new UserError('Could not read the items. Please reload and try again.'); }
  if (!Array.isArray(raw) || raw.length === 0) throw new UserError('Add at least one item.');
  if (raw.length > 200) throw new UserError('Up to 200 items at a time.');
  return raw.map((l, i) => {
    const r = schema.safeParse(l);
    if (!r.success) throw new UserError(`Item ${i + 1}: ${r.error.issues[0]?.message ?? 'please check it.'}`);
    return r.data;
  });
}
async function gate(...perms: Permission[]) {
  const ctx = await requireTenant(undefined, 'franchise_ordering');
  if (!perms.some((p) => can(ctx.permissions, p))) throw new UserError('You do not have permission for this.');
  return ctx;
}
function done(path: string): never {
  revalidatePath('/orders', 'layout');
  revalidatePath('/dues', 'layout');
  revalidatePath('/stock', 'layout');
  revalidatePath('/dashboard');
  redirect(path);
}
type OrderRow = { id: string; number: string; status: string; outlet_id: string; outlet: string; warehouse_id: string; warehouse: string; total: string; created_by: string; prices_include_gst: boolean };
async function loadOrder(tx: Tx, id: string): Promise<OrderRow> {
  const [o] = await tx<OrderRow[]>`SELECT f.id, f.number, f.status, f.outlet_id, o.name AS outlet, f.warehouse_id, w.name AS warehouse, f.total, f.created_by, f.prices_include_gst
    FROM franchise_orders f JOIN outlets o ON o.id = f.outlet_id JOIN warehouses w ON w.id = f.warehouse_id WHERE f.id = ${id} FOR UPDATE OF f`;
  if (!o) throw new UserError('Order not found.');
  return o;
}
async function myOutlet(tx: Tx, ctx: TenantContext, outletId: string) {
  if (!(await myLocations(tx, ctx)).some((l) => l.type === 'outlet' && l.id === outletId)) throw new UserError('Choose one of your outlets.');
}

// ---------- place an order ----------
const orderLine = z.object({ productId: z.uuid('Choose an item.'), unitId: z.uuid('Choose a unit.'), qty: z.coerce.number().positive('Quantity must be more than 0.').max(1e6) });

export async function placeOrderAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('orders.place');
    const h = parse(z.object({ key, outletId: z.uuid('Choose the outlet.'), neededBy: z.string().optional().transform((v) => v || undefined), notes: optText(1000) }), fd);
    const ls = lines(orderLine, fd);
    if (new Set(ls.map((l) => l.productId)).size !== ls.length) throw new UserError('An item is listed twice. Put the full quantity on one line.');
    if (h.neededBy && h.neededBy < today()) throw new UserError('“Needed by” cannot be in the past.');
    const id = await withTenant(ctx, async (tx) => {
      const [dup] = await tx`SELECT id FROM franchise_orders WHERE idempotency_key = ${h.key} AND created_by = ${ctx.userId}`;
      if (dup) return dup.id as string;
      await myOutlet(tx, ctx, h.outletId);
      const [o] = await tx<{ id: string; name: string; gstin: string | null; state: string | null; warehouse_id: string | null }[]>`
        SELECT o.id, o.name, o.gstin, o.state, coalesce(o.supply_warehouse_id, (SELECT id FROM warehouses WHERE status = 'active' ORDER BY created_at LIMIT 1)) AS warehouse_id
        FROM outlets o WHERE o.id = ${h.outletId} AND o.status = 'active'`;
      if (!o) throw new UserError('This outlet is not active.');
      if (!o.warehouse_id) throw new UserError('No warehouse supplies this outlet yet. Ask Head Office to set one.');
      const [w] = await tx<{ gstin: string | null; state: string | null }[]>`SELECT gstin, state FROM warehouses WHERE id = ${o.warehouse_id}`;
      const inclusive = await gstInclusiveNow(tx, 'franchise');
      const cat = await orderCatalog(tx, inclusive);
      const priced = ls.map((l) => {
        const p = cat.find((c) => c.id === l.productId);
        if (!p) throw new UserError('One of the items cannot be ordered any more. Reload the page.');
        const u = p.units.find((x) => x.id === l.unitId);
        if (!u) throw new UserError(`${p.name}: choose one of its units.`);
        return { ...l, p, factor: u.factor, rate: Math.round(p.rate * u.factor * 10000) / 10000, gstRate: p.gstRate };
      });
      const taxType = taxTypeFor(w, o);
      const t = computeTotals(priced.map((l) => ({ qty: l.qty, rate: l.rate, gstRate: l.gstRate })), taxType, 0, 0, inclusive);
      const settings = await purchaseSettings(tx);
      const dues = await outletDues(tx, o.id);
      const auto = t.total < settings.order_auto_approve_below && !creditProblem(dues, t.total);
      const number = await nextNumber(tx, 'franchise_order', 'FO-');
      const [f] = await tx<{ id: string }[]>`
        INSERT INTO franchise_orders (tenant_id, number, outlet_id, warehouse_id, status, needed_by, tax_type, subtotal, tax_total, total, notes,
                                      decision_note, decided_at, idempotency_key, created_by, prices_include_gst)
        VALUES (${ctx.tenantId}, ${number}, ${o.id}, ${o.warehouse_id}, ${auto ? 'approved' : 'submitted'}, ${h.neededBy ?? null}, ${taxType},
                ${t.subtotal}, ${t.tax}, ${t.total}, ${h.notes ?? ''}, ${auto ? `Auto-approved: below ${inr(settings.order_auto_approve_below)}` : null},
                ${auto ? new Date() : null}, ${h.key}, ${ctx.userId}, ${inclusive})
        RETURNING id`;
      for (const [i, l] of priced.entries()) {
        await tx`INSERT INTO franchise_order_lines (tenant_id, order_id, line_no, product_id, unit_id, factor, qty, rate, gst_rate, approved_qty)
          VALUES (${ctx.tenantId}, ${f.id}, ${i + 1}, ${l.productId}, ${l.unitId}, ${l.factor}, ${l.qty}, ${l.rate}, ${l.gstRate}, ${auto ? l.qty : null})`;
      }
      await notify(tx, ctx, auto
        ? { audience: 'orders.dispatch', kind: 'order_approved', title: `Pack ${number} for ${o.name}`, body: `${priced.length} items · ${inr(t.total)}`, link: `/orders/${f.id}`, dedupe: `fo:${f.id}:approved` }
        : { audience: 'orders.approve', kind: 'order_new', title: `New order ${number} from ${o.name}`, body: `${priced.length} items · ${inr(t.total)}`, link: `/orders/${f.id}`, dedupe: `fo:${f.id}:new`, outletId: o.id });
      return f.id;
    });
    done(`/orders/${id}?saved=1`);
  });
}

// ---------- approve / reject ----------
export async function decideOrderAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('orders.approve');
    const h = parse(z.object({ id: z.uuid(), decision: z.enum(['approved', 'rejected']), note: optText(500), override: z.string().optional() }), fd);
    const ls = h.decision === 'approved' ? lines(z.object({ lineId: z.uuid(), qty: qty('Approved quantity') }), fd) : [];
    await withTenant(ctx, async (tx) => {
      const o = await loadOrder(tx, h.id);
      if (!(await outletVisible(tx, ctx, o.outlet_id))) throw new UserError('Order not found.');
      if (o.status !== 'submitted') throw new UserError('This order is not waiting for approval. Reload the page.');
      if (o.created_by === ctx.userId) throw new UserError('You placed this order. Another person must approve it.');
      if (h.decision === 'rejected') {
        if (!h.note) throw new UserError('Write why the order is rejected.');
        await tx`UPDATE franchise_orders SET status = 'rejected', decision_note = ${h.note}, decided_by = ${ctx.userId}, decided_at = now() WHERE id = ${o.id}`;
        await notify(tx, ctx, { audience: 'orders.place', kind: 'order_rejected', title: `${o.number} was not approved`, body: h.note, link: `/orders/${o.id}`, dedupe: `fo:${o.id}:rejected`, outletId: o.outlet_id });
        return;
      }
      const db = await tx<{ id: string; qty: string; rate: string; gst_rate: string }[]>`SELECT id, qty, rate, gst_rate FROM franchise_order_lines WHERE order_id = ${o.id}`;
      const approved = db.map((l) => {
        const x = ls.find((y) => y.lineId === l.id);
        const q = x ? x.qty : Number(l.qty);
        if (q > Number(l.qty) + 1e-9) throw new UserError('Approved quantity cannot be more than ordered.');
        return { ...l, q };
      });
      if (!approved.some((l) => l.q > 0)) throw new UserError('Nothing is approved. Reject the order instead.');
      const amount = computeTotals(approved.map((l) => ({ qty: l.q, rate: Number(l.rate), gstRate: Number(l.gst_rate) })), 'intra', 0, 0, o.prices_include_gst).total;
      const problem = creditProblem(await outletDues(tx, o.outlet_id), amount);
      if (problem && !h.override) throw new UserError(`${problem} Tick “Approve anyway” and write why, or reject the order.`);
      if (problem && !h.note) throw new UserError('Write why you approve it anyway.');
      for (const l of approved) await tx`UPDATE franchise_order_lines SET approved_qty = ${l.q} WHERE id = ${l.id}`;
      await tx`UPDATE franchise_orders SET status = 'approved', decision_note = ${problem ? `Approved over credit check: ${h.note}` : h.note ?? null},
               decided_by = ${ctx.userId}, decided_at = now() WHERE id = ${o.id}`;
      await notify(tx, ctx, { audience: 'orders.dispatch', kind: 'order_approved', title: `Pack ${o.number} for ${o.outlet}`, body: `${inr(amount)}`, link: `/orders/${o.id}`, dedupe: `fo:${o.id}:approved` });
      await notify(tx, ctx, { audience: 'orders.place', kind: 'order_approved', title: `${o.number} approved`, body: 'It will be packed and sent.', link: `/orders/${o.id}`, dedupe: `fo:${o.id}:approved:outlet`, outletId: o.outlet_id });
    });
    done(`/orders/${h.id}`);
  });
}

export async function cancelOrderAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('orders.place', 'orders.approve');
    const h = parse(z.object({ id: z.uuid(), note: optText(500) }), fd);
    await withTenant(ctx, async (tx) => {
      const o = await loadOrder(tx, h.id);
      if (!(await outletVisible(tx, ctx, o.outlet_id))) throw new UserError('Order not found.');
      if (!['submitted', 'approved'].includes(o.status)) throw new UserError('Once packed and sent, an order cannot be cancelled.');
      if (o.created_by !== ctx.userId && !can(ctx.permissions, 'orders.approve')) throw new UserError('Only the person who ordered, or an approver, can cancel it.');
      if (!h.note) throw new UserError('Write why the order is cancelled.');
      await tx`UPDATE franchise_orders SET status = 'cancelled', decision_note = ${h.note}, decided_by = ${ctx.userId}, decided_at = now() WHERE id = ${o.id}`;
    });
    done(`/orders/${h.id}`);
  });
}

// ---------- dispatch from the warehouse ----------
export async function dispatchOrderAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('orders.dispatch');
    const h = parse(z.object({ key, id: z.uuid(), vehicleNo: optText(20) }), fd);
    const ls = lines(z.object({ lineId: z.uuid(), qty: qty('Packed quantity') }), fd);
    await withTenant(ctx, async (tx) => {
      const o = await loadOrder(tx, h.id);
      if (o.status === 'dispatched') return; // a double tap: already sent
      if (o.status !== 'approved') throw new UserError('Only an approved order can be sent.');
      if (!(await myLocations(tx, ctx)).some((l) => l.type === 'warehouse' && l.id === o.warehouse_id)) throw new UserError(`You do not work at ${o.warehouse}.`);
      const db = await tx<{ id: string; product_id: string; name: string; stock_unit: string; unit_id: string; factor: string; approved_qty: string }[]>`
        SELECT l.id, l.product_id, p.name, su.code AS stock_unit, l.unit_id, l.factor, l.approved_qty
        FROM franchise_order_lines l JOIN products p ON p.id = l.product_id JOIN units su ON su.id = p.stock_unit_id WHERE l.order_id = ${o.id} ORDER BY l.line_no`;
      const send = db.map((l) => {
        const x = ls.find((y) => y.lineId === l.id);
        const q = x ? x.qty : 0;
        if (q > Number(l.approved_qty) + 1e-9) throw new UserError(`${l.name}: cannot send more than approved (${Number(l.approved_qty)}).`);
        return { ...l, q };
      });
      if (!send.some((l) => l.q > 0)) throw new UserError('Enter the packed quantity for at least one item.');
      const mv = await createMovement(tx, ctx, { key: h.key, type: 'dispatch', from: { type: 'warehouse', id: o.warehouse_id }, to: { type: 'outlet', id: o.outlet_id },
        reference: o.number, notes: `${o.number} to ${o.outlet}` });
      if (mv.duplicate) return;
      for (const l of send) {
        await tx`UPDATE franchise_order_lines SET dispatched_qty = ${l.q} WHERE id = ${l.id}`;
        if (l.q > 0) {
          await post(tx, { movementId: mv.id, productId: l.product_id, productName: l.name, stockUnit: l.stock_unit, loc: { type: 'warehouse', id: o.warehouse_id, name: o.warehouse },
            qty: -l.q * Number(l.factor), enteredQty: -l.q, enteredUnitId: l.unit_id });
        }
      }
      await tx`UPDATE franchise_orders SET status = 'dispatched', dispatch_movement_id = ${mv.id}, vehicle_no = ${h.vehicleNo?.toUpperCase() ?? null},
               dispatched_by = ${ctx.userId}, dispatched_at = now() WHERE id = ${o.id}`;
      await notify(tx, ctx, { audience: 'orders.receive', kind: 'order_dispatched', title: `${o.number} is on the way`, body: h.vehicleNo ? `Vehicle ${h.vehicleNo.toUpperCase()}` : 'Check and confirm when it arrives.',
        link: `/orders/${o.id}`, dedupe: `fo:${o.id}:dispatched`, outletId: o.outlet_id });
    });
    done(`/orders/${h.id}`);
  });
}

// ---------- outlet confirms receipt → stock in + invoice ----------
export async function receiveOrderAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('orders.receive', 'orders.approve');
    const h = parse(z.object({ key, id: z.uuid(), note: optText(500) }), fd);
    const ls = lines(z.object({ lineId: z.uuid(), received: qty('Received quantity'), damaged: qty('Damaged quantity'), remark: optText(200) }), fd);
    await withTenant(ctx, async (tx) => {
      const o = await loadOrder(tx, h.id);
      if (o.status === 'received') return; // a double tap
      if (o.status !== 'dispatched') throw new UserError('This order has not been sent yet.');
      // Outlet staff confirm for their own outlet; an approver may confirm on the outlet's behalf.
      const mine = (await myLocations(tx, ctx)).some((l) => l.type === 'outlet' && l.id === o.outlet_id);
      if (!mine && !(can(ctx.permissions, 'orders.approve') && (await outletVisible(tx, ctx, o.outlet_id)))) throw new UserError('Order not found.');
      const db = await tx<{ id: string; product_id: string; name: string; unit_id: string; unit: string; factor: string; dispatched_qty: string | null; rate: string; gst_rate: string }[]>`
        SELECT l.id, l.product_id, p.name, l.unit_id, u.name AS unit, l.factor, l.dispatched_qty, l.rate, l.gst_rate
        FROM franchise_order_lines l JOIN products p ON p.id = l.product_id JOIN units u ON u.id = l.unit_id WHERE l.order_id = ${o.id} ORDER BY l.line_no`;
      const got = db.filter((l) => Number(l.dispatched_qty) > 0).map((l) => {
        const x = ls.find((y) => y.lineId === l.id);
        if (!x) throw new UserError(`${l.name}: enter what arrived (0 if nothing).`);
        if (x.received > Number(l.dispatched_qty) + 1e-9) throw new UserError(`${l.name}: ${Number(l.dispatched_qty)} ${l.unit} were sent. Enter what actually arrived.`);
        if (x.damaged > x.received + 1e-9) throw new UserError(`${l.name}: damaged cannot be more than received.`);
        if ((x.damaged > 0 || x.received < Number(l.dispatched_qty)) && !x.remark) throw new UserError(`${l.name}: write what was short or damaged.`);
        return { ...l, ...x, good: Number((x.received - x.damaged).toFixed(4)) };
      });
      const mv = await createMovement(tx, ctx, { key: h.key, type: 'order_receipt', to: { type: 'outlet', id: o.outlet_id }, reference: o.number, notes: `Received ${o.number}` });
      if (mv.duplicate) return;
      // Good quantity goes into outlet stock with the batches it left the warehouse with (first expiry first), valued at the
      // franchise rate (ex-GST, per stock unit): warehouse cost is head-office data the outlet must not see (audit M2).
      const [{ dispatch_movement_id: dmv }] = await tx`SELECT dispatch_movement_id FROM franchise_orders WHERE id = ${o.id}`;
      for (const l of got) {
        await tx`UPDATE franchise_order_lines SET received_qty = ${l.received}, damaged_qty = ${l.damaged}, receipt_remark = ${l.remark ?? null} WHERE id = ${l.id}`;
        let left = l.good * Number(l.factor);
        if (left <= 0) continue;
        const exGst = o.prices_include_gst ? Number(l.rate) / (1 + Number(l.gst_rate) / 100) : Number(l.rate);
        const unitCost = Math.round((exGst / Number(l.factor)) * 10000) / 10000;
        const sent = await tx<{ batch_id: string | null; qty: string }[]>`
          SELECT batch_id, -qty AS qty FROM stock_ledger WHERE movement_id = ${dmv} AND product_id = ${l.product_id} ORDER BY id`;
        for (const s of sent) {
          if (left <= 1e-9) break;
          const take = Math.min(left, Number(s.qty));
          await post(tx, { movementId: mv.id, productId: l.product_id, productName: l.name, stockUnit: '', loc: { type: 'outlet', id: o.outlet_id, name: o.outlet },
            qty: take, unitCost, batchId: s.batch_id });
          left -= take;
        }
      }
      await tx`UPDATE franchise_orders SET status = 'received', receipt_movement_id = ${mv.id}, receipt_note = ${h.note ?? null},
               received_by = ${ctx.userId}, received_at = now() WHERE id = ${o.id}`;

      // Invoice for what arrived in good condition, at the order's rates.
      const billed = got.filter((l) => l.good > 0);
      if (billed.length) {
        // Same GST mode as the order: the outlet pays the price it ordered at, whatever the setting is now.
        const [f] = await tx<{ tax_type: 'intra' | 'inter'; prices_include_gst: boolean }[]>`SELECT tax_type, prices_include_gst FROM franchise_orders WHERE id = ${o.id}`;
        const t = computeTotals(billed.map((l) => ({ qty: l.good, rate: Number(l.rate), gstRate: Number(l.gst_rate) })), f.tax_type, 0, 0, f.prices_include_gst);
        const { terms } = await outletDues(tx, o.outlet_id);
        const number = await nextNumber(tx, 'franchise_invoice', 'FI-');
        const [inv] = await tx<{ id: string }[]>`
          INSERT INTO franchise_invoices (tenant_id, number, outlet_id, order_id, invoice_date, due_date, tax_type, subtotal, cgst, sgst, igst, total, created_by, prices_include_gst)
          VALUES (${ctx.tenantId}, ${number}, ${o.outlet_id}, ${o.id}, ${today()}, ${today()}::date + ${terms}::int, ${f.tax_type}, ${t.subtotal}, ${t.cgst}, ${t.sgst}, ${t.igst}, ${t.total}, ${ctx.userId}, ${f.prices_include_gst})
          RETURNING id`;
        for (const [i, l] of billed.entries()) {
          await tx`INSERT INTO franchise_invoice_lines (tenant_id, invoice_id, product_id, description, qty, unit_id, rate, gst_rate, taxable, tax)
            VALUES (${ctx.tenantId}, ${inv.id}, ${l.product_id}, ${l.name}, ${l.good}, ${l.unit_id}, ${l.rate}, ${l.gst_rate}, ${t.rows[i].taxable}, ${t.rows[i].tax})`;
        }
      }
      // Advance payments already received from this outlet settle the new invoice straight away.
      await tx`SELECT franchise_auto_allocate(p.id) FROM franchise_payments p JOIN franchise_payment_balances b ON b.payment_id = p.id
               WHERE p.outlet_id = ${o.outlet_id} AND p.status = 'posted' AND b.unallocated > 0 ORDER BY p.paid_on, p.created_at`;
      const issues = got.filter((l) => l.received < Number(l.dispatched_qty) || l.damaged > 0);
      if (issues.length) {
        await notify(tx, ctx, { audience: 'orders.approve', kind: 'order_received', title: `${o.number}: short or damaged at ${o.outlet}`,
          body: issues.map((l) => `${l.name}: ${l.remark}`).join(' · '), link: `/orders/${o.id}`, dedupe: `fo:${o.id}:issues`, outletId: o.outlet_id });
      }
    });
    done(`/orders/${h.id}?received=1`);
  });
}

// ---------- payments from outlets ----------
function franchiseMoneyError(e: unknown): never {
  const msg = e instanceof Error ? e.message : '';
  if (msg.includes('franchise_payments_no_duplicate_ref')) throw new UserError('A payment with this reference (UTR / cheque no.) is already recorded. Nothing was saved.');
  if (msg.includes('PAYMENT_STATUS_CHANGE')) throw new UserError('This payment cannot be changed that way any more. Reload the page.');
  moneyError(e);
}

export async function recordDuesPaymentAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('orders.place', 'payments.record');
    const h = parse(z.object({
      key, outletId: z.uuid('Choose the outlet.'), amount: money('Amount'),
      method: z.enum(Object.keys(PAYMENT_METHODS) as [string, ...string[]], 'Choose how it was paid.'),
      reference: z.string().trim().max(60).optional().transform((v) => v?.toUpperCase() || undefined),
      paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the payment date.'), notes: optText(1000),
    }), fd);
    if (h.method !== 'cash' && !h.reference) throw new UserError('Enter the UTR / cheque / reference number (needed for every non-cash payment).');
    if (h.paidOn > today()) throw new UserError('The payment date cannot be in the future.');
    const file = fd.get('proof');
    const id = await withTenant(ctx, async (tx) => {
      const [dup] = await tx`SELECT id FROM franchise_payments WHERE idempotency_key = ${h.key} AND created_by = ${ctx.userId}`;
      if (dup) return dup.id as string;
      // Head Office accounts records straight into the books; a franchisee's report waits until accounts sees the money.
      const office = can(ctx.permissions, 'payments.record');
      if (office ? !(await outletVisible(tx, ctx, h.outletId)) : !(await myLocations(tx, ctx)).some((l) => l.type === 'outlet' && l.id === h.outletId)) {
        throw new UserError('Choose one of your outlets.');
      }
      const [o] = await tx`SELECT name FROM outlets WHERE id = ${h.outletId}`;
      const number = await nextNumber(tx, 'franchise_payment', 'FP-');
      let p: { id: string };
      try {
        [p] = await tx.savepoint((sp) => sp<{ id: string }[]>`
          INSERT INTO franchise_payments (tenant_id, number, outlet_id, amount, method, reference, paid_on, notes, idempotency_key, created_by)
          VALUES (${ctx.tenantId}, ${number}, ${h.outletId}, ${h.amount}, ${h.method}, ${h.reference ?? null}, ${h.paidOn}, ${h.notes ?? ''}, ${h.key}, ${ctx.userId})
          RETURNING id`);
      } catch (e) { franchiseMoneyError(e); }
      if (file instanceof File && file.size > 0) {
        const docId = await saveDocument(tx, { tenantId: ctx.tenantId, userId: ctx.userId, entityType: 'franchise_payment', entityId: p.id, label: 'Payment proof', file });
        await tx`UPDATE franchise_payments SET proof_document_id = ${docId} WHERE id = ${p.id}`;
      }
      if (office) await tx`SELECT set_franchise_payment_status(${p.id}::uuid, 'posted', 'Recorded by Head Office')`;
      else {
        await notify(tx, ctx, { audience: 'payments.record', kind: 'dues_payment', title: `${o.name} reports a payment of ${inr(h.amount)}`,
          body: `${PAYMENT_METHODS[h.method]}${h.reference ? ` · ${h.reference}` : ''} · check the bank and confirm`, link: `/dues/payments/${p.id}`, dedupe: `fp:${p.id}:pending` });
      }
      return p.id;
    });
    done(`/dues/payments/${id}?saved=1`);
  });
}

export async function decideDuesPaymentAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('payments.record');
    const h = parse(z.object({ id: z.uuid(), decision: z.enum(['posted', 'rejected', 'bounced']), note: optText(500) }), fd);
    await withTenant(ctx, async (tx) => {
      const [p] = await tx`SELECT id, number, outlet_id, amount, created_by FROM franchise_payments WHERE id = ${h.id}`;
      if (!p || !(await outletVisible(tx, ctx, p.outlet_id))) throw new UserError('Payment not found.');
      if (h.decision !== 'posted' && !h.note) throw new UserError(h.decision === 'bounced' ? 'Write the bank’s reason.' : 'Write why it is not accepted.');
      if (h.decision === 'bounced' && !can(ctx.permissions, 'payments.approve')) throw new UserError('Marking a payment as bounced needs the “Approve payments” permission.');
      try { await tx.savepoint((sp) => sp`SELECT set_franchise_payment_status(${p.id}::uuid, ${h.decision}, ${h.note ?? null})`); } catch (e) { franchiseMoneyError(e); }
      const word = { posted: 'received', rejected: 'not found in the bank', bounced: 'bounced' }[h.decision];
      await notify(tx, ctx, { audience: 'orders.place', kind: `payment_${h.decision}`, title: `Payment ${p.number} ${word}`, body: h.note ?? `${inr(Number(p.amount))}`,
        link: `/dues/payments/${p.id}`, dedupe: `fp:${p.id}:${h.decision}`, outletId: p.outlet_id });
    });
    done(`/dues/payments/${h.id}`);
  });
}
