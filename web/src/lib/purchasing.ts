// Purchasing and payables: labels, GST maths, settings, approvals, notifications and database error messages.
// Totals are always recomputed on the server from the lines; the browser's numbers are only a preview.
import type { Tx } from './db';
import type { T } from './i18n';
import { UserError } from './errors';
import { lineGst, pricesIncludeGst, type GstMode, type PriceArea } from './gst';
import { GST_STATE_CODE } from './india';
import type { TenantContext } from './session';

type Tone = 'green' | 'red' | 'blue' | 'amber' | 'gray';

export const PR_STATUS: Record<string, [string, Tone]> = {
  submitted: ['Waiting for approval', 'amber'], approved: ['Approved', 'green'], rejected: ['Rejected', 'red'],
  cancelled: ['Cancelled', 'gray'], ordered: ['Ordered', 'blue'],
};
export const PO_STATUS: Record<string, [string, Tone]> = {
  pending_approval: ['Waiting for approval', 'amber'], approved: ['Approved', 'green'], sent: ['Sent to vendor', 'blue'],
  partly_received: ['Partly received', 'amber'], received: ['Received', 'green'], closed: ['Closed', 'gray'],
  cancelled: ['Cancelled', 'gray'], rejected: ['Rejected', 'red'],
};
export const PAYMENT_STATUS: Record<string, [string, Tone]> = {
  pending_approval: ['Waiting for approval', 'amber'], posted: ['Paid', 'green'], rejected: ['Rejected', 'red'],
  bounced: ['Bounced', 'red'], reversed: ['Reversed', 'gray'],
};
export const PAYMENT_METHODS: Record<string, string> = {
  upi: 'UPI', neft: 'NEFT', rtgs: 'RTGS', imps: 'IMPS', bank_transfer: 'Bank transfer', cheque: 'Cheque', cash: 'Cash', other: 'Other',
};
export const REJECT_REASONS = ['Damaged', 'Poor quality', 'Expired / near expiry', 'Wrong item', 'Extra quantity (not ordered)', 'Short weight', 'Other'];
export const LEDGER_LABELS: Record<string, string> = {
  opening: 'Opening balance', bill: 'Bill', payment: 'Payment', refund: 'Refund received', bounced: 'Payment bounced',
  reversed: 'Payment reversed', debit_note: 'Debit note', credit_note: 'Credit note',
};

/** Bill status as people say it, from the stored status and the outstanding amount. */
export function billState(status: string, total: number, outstanding: number, dueDate: string | Date, today = new Date()): [string, Tone] {
  if (status === 'cancelled') return ['Cancelled', 'gray'];
  if (status === 'disputed') return ['Disputed', 'red'];
  if (outstanding <= 0) return ['Paid', 'green'];
  const due = new Date(dueDate); due.setHours(0, 0, 0, 0);
  const t = new Date(today); t.setHours(0, 0, 0, 0);
  const days = Math.round((due.getTime() - t.getTime()) / 86_400_000);
  if (days < 0) return [`Overdue ${-days} day${days === -1 ? '' : 's'}`, 'red'];
  if (outstanding < total) return [days === 0 ? 'Part paid · due today' : 'Part paid', 'amber'];
  return [days === 0 ? 'Due today' : `Due in ${days} day${days === 1 ? '' : 's'}`, days <= 3 ? 'amber' : 'blue'];
}

// ---------- labels in the user's language (English maps above stay the source) ----------
export const poLabel = (t: T, s: string) => t.dyn(`master.po.${s}`, PO_STATUS[s]?.[0] ?? s);
export const prLabel = (t: T, s: string) => t.dyn(`purchasing.pr.${s}`, PR_STATUS[s]?.[0] ?? s);
export const payLabel = (t: T, s: string) => t.dyn(`purchasing.pay.${s}`, PAYMENT_STATUS[s]?.[0] ?? s);
export const ledgerLabelT = (t: T, k: string) => t.dyn(`master.ledger.${k}`, LEDGER_LABELS[k] ?? k);
export const methodsT = (t: T) => Object.fromEntries(Object.entries(PAYMENT_METHODS).map(([k, v]) => [k, t.dyn(`orders.method.${k}`, v)]));
/** Reject reasons are saved in English; this is only the label. */
export const rejectReasonT = (t: T, r: string) => t.dyn(`purchasing.reject.${r}`, r);

// ---------- GST ----------
const STATE_CODE = new Map<string, string>(Object.entries(GST_STATE_CODE).map(([n, c]) => [n.toLowerCase(), c]));
const stateOf = (p: { gstin?: string | null; state?: string | null }) =>
  p.gstin?.slice(0, 2) ?? (p.state ? STATE_CODE.get(p.state.toLowerCase()) ?? p.state.toLowerCase() : null);

/** CGST+SGST when vendor and receiving warehouse are in the same state, IGST otherwise. Unknown state = same state. */
export function taxTypeFor(vendor: { gstin?: string | null; state?: string | null }, warehouse: { gstin?: string | null; state?: string | null }) {
  const a = stateOf(vendor), b = stateOf(warehouse);
  return a && b && a !== b ? 'inter' as const : 'intra' as const;
}

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export type TaxLine = { qty: number; rate: number; gstRate: number };
/** Line taxable value and tax (rates excluding GST, or including it when `inclusive`), then totals with the tax split into CGST/SGST (halves) or IGST. */
export function computeTotals(lines: TaxLine[], taxType: 'intra' | 'inter', otherCharges = 0, roundOff = 0, inclusive = false) {
  const rows = lines.map((l) => lineGst(l.qty, l.rate, l.gstRate, inclusive));
  const subtotal = r2(rows.reduce((s, x) => s + x.taxable, 0));
  const tax = r2(rows.reduce((s, x) => s + x.tax, 0));
  const cgst = taxType === 'intra' ? r2(tax / 2) : 0;
  const sgst = taxType === 'intra' ? r2(tax - cgst) : 0;
  const igst = taxType === 'inter' ? tax : 0;
  return { rows, subtotal, tax, cgst, sgst, igst, total: r2(subtotal + tax + otherCharges + roundOff) };
}

/** Indian financial year label for a date: 2026-27. */
export function fiscalYear(d: string | Date) {
  const x = new Date(d); const y = x.getMonth() >= 3 ? x.getFullYear() : x.getFullYear() - 1;
  return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
}

// ---------- settings ----------
export type PurchaseSettings = { po_second_approval_above: number; payment_approval_above: number; reminder_before_days: number; overdue_repeat_days: number; over_receipt_percent: number;
  franchise_markup_percent: number; order_auto_approve_below: number; gst_price_mode: GstMode };
export async function purchaseSettings(tx: Tx): Promise<PurchaseSettings> {
  const [s] = await tx`SELECT po_second_approval_above, payment_approval_above, reminder_before_days, overdue_repeat_days, over_receipt_percent,
                              franchise_markup_percent, order_auto_approve_below, gst_price_mode
                       FROM purchase_settings WHERE tenant_id = current_tenant_id()`;
  return {
    po_second_approval_above: Number(s?.po_second_approval_above ?? 50000), payment_approval_above: Number(s?.payment_approval_above ?? 25000),
    reminder_before_days: Number(s?.reminder_before_days ?? 3), overdue_repeat_days: Number(s?.overdue_repeat_days ?? 7),
    over_receipt_percent: Number(s?.over_receipt_percent ?? 0),
    franchise_markup_percent: Number(s?.franchise_markup_percent ?? 10), order_auto_approve_below: Number(s?.order_auto_approve_below ?? 0),
    gst_price_mode: (s?.gst_price_mode ?? 'standard') as GstMode,
  };
}

/** Do prices entered in this area include GST, under the business's current setting? Saved documents keep their own snapshot. */
export async function gstInclusiveNow(tx: Tx, area: PriceArea) {
  return pricesIncludeGst((await purchaseSettings(tx)).gst_price_mode, area);
}

/** Next document number (gap-free per business), e.g. PO-00012. */
export async function nextNumber(tx: Tx, key: string, prefix: string) {
  const [{ n }] = await tx<{ n: string }[]>`SELECT next_number(${key}, ${prefix}, 5) AS n`;
  return n;
}

/** In-app notification for everyone holding `audience` (and, with outletId, that outlet in scope); with userId, that person only. The dedupe key makes repeats harmless. */
export async function notify(tx: Tx, ctx: TenantContext, n: { audience: string; kind: string; title: string; body?: string; link?: string; dedupe: string; outletId?: string; userId?: string }) {
  await tx`INSERT INTO notifications (tenant_id, audience, kind, title, body, link, dedupe_key, outlet_id, user_id)
           VALUES (${ctx.tenantId}, ${n.audience}, ${n.kind}, ${n.title.slice(0, 160)}, ${(n.body ?? '').slice(0, 500)}, ${n.link ?? null}, ${n.dedupe}, ${n.outletId ?? null}, ${n.userId ?? null})
           ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`;
}

/** Turns money/purchase database refusals into plain messages. Anything else is re-thrown. */
export function moneyError(e: unknown): never {
  const msg = e instanceof Error ? e.message : '';
  const detail = (e as { detail?: string })?.detail ?? '';
  const num = (k: string) => { const m = new RegExp(`${k}=([-0-9.]+)`).exec(detail); return m ? `₹${Number(m[1]).toLocaleString('en-IN', { maximumFractionDigits: 2 })}` : ''; };
  if (msg.includes('purchase_invoices_no_duplicate')) throw new UserError('This vendor bill number is already entered for this financial year. Open the existing bill instead.');
  if (msg.includes('vendor_payments_no_duplicate_ref')) throw new UserError('A payment with this reference (UTR / cheque no.) is already recorded for this vendor. Nothing was saved.');
  if (msg.includes('OVER_ALLOCATION_INVOICE')) throw new UserError(`That is more than the bill's pending amount (${num('outstanding')}).`);
  if (msg.includes('OVER_ALLOCATION_SOURCE')) throw new UserError(`That is more than the amount still free to use (${num('available')}).`);
  if (msg.includes('INVOICE_CANCELLED')) throw new UserError('This bill is cancelled.');
  if (msg.includes('VENDOR_MISMATCH')) throw new UserError('The payment and the bill belong to different vendors.');
  if (msg.includes('SOURCE_NOT_POSTED')) throw new UserError('Only a completed payment or note can be used.');
  if (msg.includes('ALLOCATION_ALREADY_REVERSED')) throw new UserError('This has already been undone.');
  if (msg.includes('PAYMENT_STATUS_CHANGE')) throw new UserError('This payment cannot be changed that way any more. Reload the page.');
  throw e;
}

// ---------- page data (server) ----------
export type PartyRow = { id: string; name: string; gstin: string | null; state: string | null; terms?: number };
export async function vendorParties(tx: Tx): Promise<PartyRow[]> {
  return tx<PartyRow[]>`SELECT id, name, gstin, state, payment_terms_days AS terms FROM vendors WHERE status = 'active' ORDER BY name`;
}
export async function warehouseParties(tx: Tx, ids: string[]): Promise<PartyRow[]> {
  return tx<PartyRow[]>`SELECT id, name, gstin, state FROM warehouses WHERE id = ANY(${ids}::uuid[]) AND status = 'active' ORDER BY name`;
}
export async function vendorPrices(tx: Tx) {
  const rows = await tx<{ vendor_id: string; product_id: string; unit_id: string; price: string; is_preferred: boolean }[]>`
    SELECT vp.vendor_id, vp.product_id, vp.unit_id, vp.price, vp.is_preferred FROM vendor_products vp JOIN vendors v ON v.id = vp.vendor_id
    WHERE vp.status = 'active' AND v.status = 'active'`;
  return rows.map((r) => ({ vendorId: r.vendor_id, productId: r.product_id, unitId: r.unit_id, price: Number(r.price), preferred: r.is_preferred }));
}
export function taxMap(vendors: PartyRow[], warehouses: PartyRow[]) {
  const m: Record<string, 'intra' | 'inter'> = {};
  for (const v of vendors) for (const w of warehouses) m[`${v.id}:${w.id}`] = taxTypeFor(v, w);
  return m;
}

/** Unpaid bills of a vendor, oldest due first (disputed bills are left out of payment screens). */
export async function openBills(tx: Tx, vendorId: string) {
  const rows = await tx<{ id: string; number: string; vendor_invoice_no: string; due_date: Date; outstanding: string }[]>`
    SELECT i.id, i.number, i.vendor_invoice_no, i.due_date, b.outstanding FROM purchase_invoices i JOIN purchase_invoice_balances b ON b.invoice_id = i.id
    WHERE i.vendor_id = ${vendorId} AND i.status = 'open' AND b.outstanding > 0 ORDER BY i.due_date, i.created_at`;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return rows.map((r) => ({ id: r.id, number: r.number, vendorInvoiceNo: r.vendor_invoice_no, dueDate: new Date(r.due_date).toISOString().slice(0, 10),
    outstanding: Number(r.outstanding), overdue: new Date(r.due_date) < today }));
}
