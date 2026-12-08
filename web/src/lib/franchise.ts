// Franchise ordering and dues: labels, the price list franchisees order from, outlet balances and credit check.
import type { Tx } from './db';
import type { T } from './i18n';
import { stockCatalog, type CatalogItem } from './inventory';
import { billState, purchaseSettings, taxTypeFor } from './purchasing';

type Tone = 'green' | 'red' | 'blue' | 'amber' | 'gray';
export const ORDER_STATUS: Record<string, [string, Tone]> = {
  submitted: ['Waiting for approval', 'amber'], approved: ['Approved · to pack', 'blue'], dispatched: ['On the way', 'blue'],
  received: ['Received', 'green'], rejected: ['Rejected', 'red'], cancelled: ['Cancelled', 'gray'],
};
export const FRANCHISE_PAYMENT_STATUS: Record<string, [string, Tone]> = {
  pending: ['Being checked', 'amber'], posted: ['Received', 'green'], rejected: ['Not received', 'red'], bounced: ['Bounced', 'red'],
};
export const OUTLET_LEDGER_LABELS: Record<string, string> = { invoice: 'Invoice', payment: 'Payment', bounced: 'Payment bounced' };

/** [label, tone] in the user's language (English labels above are the fallback). */
export const orderStatus = (t: T, s: string): [string, Tone] => [t.dyn(`orders.status.${s}`, ORDER_STATUS[s]?.[0] ?? s), ORDER_STATUS[s]?.[1] ?? 'gray'];
export const paymentStatus = (t: T, s: string): [string, Tone] =>
  [t.dyn(`orders.payStatus.${s}`, FRANCHISE_PAYMENT_STATUS[s]?.[0] ?? s), FRANCHISE_PAYMENT_STATUS[s]?.[1] ?? 'gray'];
export const ledgerLabel = (t: T, type: string) => t.dyn(`orders.ledger.${type}`, OUTLET_LEDGER_LABELS[type] ?? type);
export const methodLabel = (t: T, m: string, fallback: string) => t.dyn(`orders.method.${m}`, fallback);

/** billState() (purchasing) with its label in the user's language. */
export function billStateT(t: T, status: string, total: number, outstanding: number, dueDate: string | Date): [string, Tone] {
  const [label, tone] = billState(status, total, outstanding, dueDate);
  const days = Math.abs(Number(/\d+/.exec(label)?.[0] ?? 0));
  const key = status === 'cancelled' ? 'cancelled' : status === 'disputed' ? 'disputed' : outstanding <= 0 ? 'paid'
    : label.startsWith('Overdue') ? (days === 1 ? 'overdueOne' : 'overdue') : label === 'Part paid · due today' ? 'partToday'
    : label === 'Part paid' ? 'part' : label === 'Due today' ? 'dueToday' : days === 1 ? 'dueInOne' : 'dueIn';
  return [t.dyn(`orders.bill.${key}`, label, { days }), tone];
}

export type OrderItem = CatalogItem & { rate: number; priced: boolean };
/**
 * What a franchisee can order: active, orderable stock items. Price per stock unit is the product's franchise
 * price, or cost + the business's markup when no franchise price is set. The price is in the business's GST mode
 * (`inclusive`): a franchise price is taken as entered; the cost-based price gets GST added when prices include
 * GST, so the outlet pays the same either way.
 */
export async function orderCatalog(tx: Tx, inclusive = false): Promise<OrderItem[]> {
  const [items, s, rows] = await Promise.all([
    stockCatalog(tx), purchaseSettings(tx),
    tx<{ id: string; franchise_price: string | null }[]>`SELECT id, franchise_price FROM products WHERE is_orderable AND status = 'active'`,
  ]);
  const price = new Map(rows.map((r) => [r.id, r.franchise_price]));
  const markup = 1 + Number(s.franchise_markup_percent ?? 10) / 100;
  return items.filter((i) => price.has(i.id)).map((i) => {
    const fp = price.get(i.id);
    const fromCost = i.defaultCost * markup * (inclusive ? 1 + i.gstRate / 100 : 1);
    return { ...i, priced: fp != null, rate: Math.round((fp != null ? Number(fp) : fromCost) * 10000) / 10000 };
  });
}

/** What an outlet owes now (open invoices) and its credit limit. */
export async function outletDues(tx: Tx, outletId: string) {
  const [r] = await tx<{ outstanding: string; overdue: string; credit_limit: string | null; terms: number }[]>`
    SELECT coalesce((SELECT sum(b.outstanding) FROM franchise_invoices i JOIN franchise_invoice_balances b ON b.invoice_id = i.id
                     WHERE i.outlet_id = o.id AND i.status = 'open'), 0) AS outstanding,
           coalesce((SELECT sum(b.outstanding) FROM franchise_invoices i JOIN franchise_invoice_balances b ON b.invoice_id = i.id
                     WHERE i.outlet_id = o.id AND i.status = 'open' AND i.due_date < current_date), 0) AS overdue,
           o.credit_limit, o.payment_terms_days AS terms
    FROM outlets o WHERE o.id = ${outletId}`;
  return { outstanding: Number(r?.outstanding ?? 0), overdue: Number(r?.overdue ?? 0), creditLimit: r?.credit_limit == null ? null : Number(r.credit_limit), terms: r?.terms ?? 7 };
}

/** Plain-language credit problem for an order of `amount`, or null when it fits. */
/** English without `t` (server actions; runAction translates it via err.orders.credit*). */
export function creditProblem(d: { outstanding: number; overdue: number; creditLimit: number | null }, amount: number, t?: T) {
  const inr = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  if (d.overdue > 0) return t ? t('err.orders.creditOverdue', { amount: inr(d.overdue) }) : `${inr(d.overdue)} is overdue from this outlet.`;
  if (d.creditLimit != null && d.outstanding + amount > d.creditLimit) {
    return t ? t('err.orders.creditOver', { dues: inr(d.outstanding), amount: inr(amount), limit: inr(d.creditLimit) })
      : `Dues ${inr(d.outstanding)} + this order ${inr(amount)} is over the credit limit of ${inr(d.creditLimit)}.`;
  }
  return null;
}

/** Outlets with their dues and GST type, for the order and payment forms. */
export async function outletOptions(tx: Tx, ids: string[]) {
  const rows = await tx<{ id: string; name: string; gstin: string | null; state: string | null; wgstin: string | null; wstate: string | null }[]>`
    SELECT o.id, o.name, o.gstin, o.state, w.gstin AS wgstin, w.state AS wstate FROM outlets o
    LEFT JOIN warehouses w ON w.id = coalesce(o.supply_warehouse_id, (SELECT id FROM warehouses WHERE status = 'active' ORDER BY created_at LIMIT 1))
    WHERE o.id = ANY(${ids}::uuid[]) ORDER BY o.name`;
  const out = [];
  for (const o of rows) {
    const d = await outletDues(tx, o.id);
    out.push({ id: o.id, name: o.name, dues: d.outstanding, overdue: d.overdue, creditLimit: d.creditLimit,
      taxType: taxTypeFor({ gstin: o.wgstin, state: o.wstate }, o) });
  }
  return out;
}
