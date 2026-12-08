// Data for the printable documents at /print/<type>/<id>. Each loader applies exactly the same permission,
// plan and scope checks as the screen page it prints, then shapes the rows for <PrintDoc>.
import { notFound, redirect } from 'next/navigation';
import { cache } from 'react';
import type { PrintBusiness, PrintData, PrintLine, PrintParty } from '@/components/print-doc';
import { withTenant, type Tx } from './db';
import { FRANCHISE_PAYMENT_STATUS, ORDER_STATUS } from './franchise';
import { lineGst } from './gst';
import { myLocations } from './inventory';
import { PURCHASING, can } from './permissions';
import { PAYMENT_METHODS, PAYMENT_STATUS, PO_STATUS, billState, computeTotals } from './purchasing';
import { SALES_SOURCE } from './sales';
import { outletScope } from './scope';
import { requireTenant, type TenantContext } from './session';

export const PRINT_TYPES = ['franchise-invoice', 'outlet-payment', 'vendor-payment', 'vendor-note', 'purchase-order', 'vendor-bill', 'outlet-order', 'sale'] as const;
export type PrintType = (typeof PRINT_TYPES)[number];
export const printHref = (type: PrintType, id: string) => `/print/${type}/${id}`;

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- postgres rows
const n = (v: unknown) => Number(v ?? 0);
const r2 = (x: number) => Math.round((x + Number.EPSILON) * 100) / 100;
const date = (d: Date | string | null | undefined) =>
  d ? new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date(d)) : null;
const rupees = (x: number) => `₹${new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(x)}`;
const place = (r: Row, p = '') => [r[`${p}city`], r[`${p}state`], r[`${p}pincode`]].filter(Boolean).join(', ') || null;

async function business(tx: Tx): Promise<PrintBusiness> {
  const [t] = await tx`SELECT name, legal_name, gstin, address, city, state, pincode, contact_phone, contact_email, invoice_terms, logo_document_id
                       FROM tenants WHERE id = current_tenant_id()`;
  return { name: t.name, legalName: t.legal_name, gstin: t.gstin, address: t.address, city: t.city, state: t.state, pincode: t.pincode,
    phone: t.contact_phone, email: t.contact_email, terms: t.invoice_terms ?? '', logoId: t.logo_document_id };
}
async function warehouse(tx: Tx, id: string | null | undefined, title: string): Promise<PrintParty | undefined> {
  if (!id) return undefined;
  const [w] = await tx`SELECT name, code, address, city, state, pincode, gstin, phone FROM warehouses WHERE id = ${id}`;
  return w && { title, name: `${w.name} (${w.code})`, lines: [w.address, place(w), w.gstin && `GSTIN: ${w.gstin}`, w.phone && `Phone: ${w.phone}`] };
}
const outletParty = (o: Row, title: string): PrintParty => ({ title, name: `${o.o_name} (${o.o_code})`,
  lines: [o.o_address, place(o, 'o_'), o.o_gstin ? `GSTIN: ${o.o_gstin}` : 'Unregistered (no GSTIN)', o.o_phone && `Phone: ${o.o_phone}`] });
const vendorParty = (v: Row, title: string): PrintParty => ({ title, name: v.v_business_name || v.v_name,
  lines: [v.v_business_name && v.v_business_name !== v.v_name && v.v_name, v.v_address, place(v, 'v_'), v.v_gstin ? `GSTIN: ${v.v_gstin}` : 'Unregistered (no GSTIN)',
    v.v_mobile && `Phone: ${v.v_mobile}`] });
const OUTLET_COLS = (tx: Tx) => tx`o.name AS o_name, o.code AS o_code, o.address AS o_address, o.city AS o_city, o.state AS o_state, o.pincode AS o_pincode,
  o.gstin AS o_gstin, o.phone AS o_phone`;
const VENDOR_COLS = (tx: Tx) => tx`v.name AS v_name, v.business_name AS v_business_name, v.address AS v_address, v.city AS v_city, v.state AS v_state,
  v.pincode AS v_pincode, v.gstin AS v_gstin, v.mobile AS v_mobile`;

/** CGST/SGST or IGST rows from a tax amount (odd paise go to SGST, as in computeTotals). */
function taxRows(taxType: string, tax: number, split?: { cgst: number; sgst: number; igst: number }): [string, number][] {
  const s = split ?? (taxType === 'inter' ? { cgst: 0, sgst: 0, igst: tax } : { cgst: r2(tax / 2), sgst: r2(tax - r2(tax / 2)), igst: 0 });
  return taxType === 'inter' ? [['IGST', s.igst]] : [['CGST', s.cgst], ['SGST', s.sgst]];
}
const toLines = (rows: Row[], inclusive: boolean): PrintLine[] => rows.map((l) => {
  const qty = n(l.qty), rate = n(l.rate), g = n(l.gst_rate);
  const t = l.taxable != null ? { taxable: n(l.taxable), tax: n(l.tax) } : lineGst(qty, rate, g, inclusive);
  return { description: l.description ?? l.name, hsn: l.hsn_code, qty, unit: l.unit, rate, gstRate: g, ...t };
});
const settledTable = (rows: Row[], what: string) => ({
  title: `Settled against ${what}`, head: [what === 'invoices' ? 'Invoice' : 'Bill', 'Date', 'Amount'],
  rows: rows.map((a) => [a.doc_no, date(a.doc_date) ?? '', rupees(n(a.amount))]),
});

type Loaded = { data: PrintData; back: string };
type Loader = (ctx: TenantContext, tx: Tx, id: string) => Promise<Loaded | null>;

// ---------- gates (identical to the screen pages) ----------
const GATES: Record<PrintType, () => Promise<TenantContext>> = {
  'franchise-invoice': outletMoneyGate,
  'outlet-payment': outletMoneyGate,
  'vendor-payment': () => requireTenant('payments.view', 'payments'),
  'vendor-note': () => requireTenant('payments.view', 'payments'),
  'purchase-order': () => requireTenant(PURCHASING, 'purchases'),
  'vendor-bill': () => requireTenant('payments.view', 'purchases'),
  'outlet-order': () => requireTenant(undefined, 'franchise_ordering'),
  sale: async () => {
    const ctx = await requireTenant();
    if (!can(ctx.permissions, 'sales.record') && !can(ctx.permissions, 'sales.import')) notFound();
    return ctx;
  },
};
async function outletMoneyGate() {
  const ctx = await requireTenant(undefined, 'franchise_ordering');
  if (!can(ctx.permissions, 'payments.view') && !can(ctx.permissions, 'orders.place')) redirect('/no-access');
  return ctx;
}

// ---------- loaders ----------
const LOADERS: Record<PrintType, Loader> = {
  'franchise-invoice': async (ctx, tx, id) => {
    const [i] = await tx`
      SELECT i.*, b.settled, b.outstanding, f.number AS order_no, f.warehouse_id, ${OUTLET_COLS(tx)}
      FROM franchise_invoices i JOIN franchise_invoice_balances b ON b.invoice_id = i.id JOIN outlets o ON o.id = i.outlet_id
      JOIN franchise_orders f ON f.id = i.order_id WHERE i.id = ${id} AND ${outletScope(tx, ctx)}`;
    if (!i) return null;
    const lines = await tx`SELECT l.description, l.qty, l.rate, l.gst_rate, l.taxable, l.tax, u.code AS unit, p.hsn_code FROM franchise_invoice_lines l
      JOIN units u ON u.id = l.unit_id JOIN products p ON p.id = l.product_id WHERE l.invoice_id = ${id} ORDER BY l.description`;
    const [label] = billState(i.status, n(i.total), n(i.outstanding), i.due_date);
    return { back: `/dues/invoices/${id}`, data: {
      title: 'Tax invoice', copy: 'Original for recipient', business: await business(tx), branch: await warehouse(tx, i.warehouse_id, 'Dispatched from (branch)'),
      stamp: i.status === 'cancelled' ? { text: 'CANCELLED', tone: 'red' } : n(i.outstanding) <= 0 ? { text: 'PAID', tone: 'green' } : undefined,
      meta: [['Invoice no.', i.number], ['Invoice date', date(i.invoice_date)], ['Due date', date(i.due_date)], ['Order no.', i.order_no],
        ['Place of supply', i.o_state], ['Rates', i.prices_include_gst ? 'Prices include GST' : 'Prices exclude GST']],
      party: outletParty(i, 'Bill to / Ship to'), lines: toLines(lines, i.prices_include_gst), pricesIncludeGst: i.prices_include_gst, taxType: i.tax_type,
      totals: { rows: [['Taxable value', n(i.subtotal)], ...taxRows(i.tax_type, 0, { cgst: n(i.cgst), sgst: n(i.sgst), igst: n(i.igst) }), ['Round off', 0]],
        grand: ['Grand total', n(i.total)] },
      payment: { status: label, rows: [['Paid', n(i.settled)], ['Balance due', n(i.outstanding)]] },
    } };
  },

  'outlet-payment': async (ctx, tx, id) => {
    const [p] = await tx`SELECT f.*, b.allocated, b.unallocated, o.supply_warehouse_id, ${OUTLET_COLS(tx)}
      FROM franchise_payments f JOIN franchise_payment_balances b ON b.payment_id = f.id JOIN outlets o ON o.id = f.outlet_id
      WHERE f.id = ${id} AND ${outletScope(tx, ctx)}`;
    if (!p) return null;
    const allocs = await tx`SELECT i.number AS doc_no, i.invoice_date AS doc_date, sum(a.amount) AS amount FROM franchise_allocations a
      JOIN franchise_invoices i ON i.id = a.invoice_id WHERE a.payment_id = ${id} GROUP BY i.id HAVING sum(a.amount) <> 0 ORDER BY i.invoice_date`;
    const [label] = FRANCHISE_PAYMENT_STATUS[p.status];
    return { back: `/dues/payments/${id}`, data: {
      title: 'Payment receipt', business: await business(tx), branch: await warehouse(tx, p.supply_warehouse_id, 'Branch'),
      stamp: p.status === 'posted' ? { text: 'RECEIVED', tone: 'green' } : p.status === 'pending' ? { text: 'NOT YET CONFIRMED', tone: 'amber' } : { text: label.toUpperCase(), tone: 'red' },
      meta: [['Receipt no.', p.number], ['Payment date', date(p.paid_on)], ['Paid by', PAYMENT_METHODS[p.method] ?? p.method], ['Reference (UTR / cheque)', p.reference]],
      party: outletParty(p, 'Received from'), table: settledTable(allocs, 'invoices'),
      totals: { rows: [], grand: ['Amount received', n(p.amount)] },
      payment: { status: label, rows: [['Settled against invoices', n(p.allocated)], ['Advance (not used yet)', n(p.unallocated)]] },
      notes: [p.notes && `Note: ${p.notes}`, p.status_note && `Status note: ${p.status_note}`],
      receiverSign: undefined,
    } };
  },

  'vendor-payment': async (_ctx, tx, id) => {
    const [p] = await tx`SELECT p.*, b.allocated, b.unallocated, ${VENDOR_COLS(tx)} FROM vendor_payments p
      JOIN vendor_payment_balances b ON b.payment_id = p.id JOIN vendors v ON v.id = p.vendor_id WHERE p.id = ${id}`;
    if (!p) return null;
    const allocs = await tx`SELECT i.number || ' · ' || i.vendor_invoice_no AS doc_no, i.invoice_date AS doc_date, sum(a.amount) AS amount FROM payment_allocations a
      JOIN purchase_invoices i ON i.id = a.invoice_id WHERE a.payment_id = ${id} GROUP BY i.id HAVING sum(a.amount) <> 0 ORDER BY i.invoice_date`;
    const refund = p.kind === 'refund';
    const [label] = PAYMENT_STATUS[p.status];
    return { back: `/payments/${id}`, data: {
      title: refund ? 'Refund receipt' : 'Payment voucher', business: await business(tx),
      stamp: p.status === 'posted' ? undefined : { text: label.toUpperCase(), tone: p.status === 'pending_approval' ? 'amber' : 'red' },
      meta: [['Voucher no.', p.number], ['Date', date(p.paid_on)], ['Paid by', PAYMENT_METHODS[p.method] ?? p.method], ['Reference (UTR / cheque)', p.reference]],
      party: vendorParty(p, refund ? 'Received from' : 'Paid to'), table: settledTable(allocs, 'bills'),
      totals: { rows: [], grand: [refund ? 'Amount received' : 'Amount paid', n(p.amount)] },
      payment: { status: label, rows: [['Settled against bills', n(p.allocated)], ['Advance (not used yet)', n(p.unallocated)]] },
      notes: [p.notes && `Note: ${p.notes}`, p.status_note && `Status note: ${p.status_note}`],
      receiverSign: refund ? undefined : 'Receiver’s signature',
    } };
  },

  'vendor-note': async (_ctx, tx, id) => {
    const [x] = await tx`SELECT x.*, i.number AS bill_no, i.vendor_invoice_no, g.number AS receipt_no, g.warehouse_id, ${VENDOR_COLS(tx)},
        x.amount - coalesce((SELECT sum(a.amount) FROM payment_allocations a WHERE a.note_id = x.id), 0) AS free
      FROM vendor_notes x JOIN vendors v ON v.id = x.vendor_id LEFT JOIN purchase_invoices i ON i.id = x.invoice_id
      LEFT JOIN goods_receipts g ON g.id = x.receipt_id WHERE x.id = ${id}`;
    if (!x) return null;
    const allocs = await tx`SELECT i.number || ' · ' || i.vendor_invoice_no AS doc_no, i.invoice_date AS doc_date, sum(a.amount) AS amount FROM payment_allocations a
      JOIN purchase_invoices i ON i.id = a.invoice_id WHERE a.note_id = ${id} GROUP BY i.id HAVING sum(a.amount) <> 0 ORDER BY i.invoice_date`;
    const debit = x.kind === 'debit';
    return { back: `/payments/notes/${id}`, data: {
      title: debit ? 'Debit note' : 'Credit note', business: await business(tx), branch: await warehouse(tx, x.warehouse_id, 'Goods returned from'),
      stamp: x.status === 'cancelled' ? { text: 'CANCELLED', tone: 'red' } : undefined,
      meta: [['Note no.', x.number], ['Date', date(x.note_date)], ["Vendor's note no.", x.vendor_note_no],
        ['Against bill', x.bill_no && `${x.bill_no} · ${x.vendor_invoice_no}`], ['Goods receipt', x.receipt_no]],
      party: vendorParty(x, 'Vendor'), table: settledTable(allocs, 'bills'),
      totals: { rows: [], grand: [debit ? 'Amount claimed from vendor' : 'Credit given by vendor', n(x.amount)] },
      payment: { status: n(x.free) > 0 ? 'Part not used yet' : 'Fully used against bills', rows: [['Used against bills', r2(n(x.amount) - n(x.free))], ['Not used yet', n(x.free)]] },
      notes: [`Reason: ${x.reason}`],
    } };
  },

  'purchase-order': async (_ctx, tx, id) => {
    const [o] = await tx`SELECT o.*, ${VENDOR_COLS(tx)} FROM purchase_orders o JOIN vendors v ON v.id = o.vendor_id WHERE o.id = ${id}`;
    if (!o) return null;
    const lines = await tx`SELECT p.name, p.hsn_code, un.code AS unit, l.qty, l.rate, l.gst_rate FROM purchase_order_lines l
      JOIN products p ON p.id = l.product_id JOIN units un ON un.id = l.unit_id WHERE l.order_id = ${id} ORDER BY l.line_no`;
    const [label] = PO_STATUS[o.status];
    return { back: `/purchases/orders/${id}`, data: {
      title: 'Purchase order', business: await business(tx), branch: await warehouse(tx, o.warehouse_id, 'Deliver to'),
      stamp: ['cancelled', 'rejected'].includes(o.status) ? { text: label.toUpperCase(), tone: 'red' } : o.status === 'pending_approval' ? { text: 'NOT APPROVED YET', tone: 'amber' } : undefined,
      meta: [['PO no.', o.number], ['Order date', date(o.order_date)], ['Deliver by', date(o.expected_date)], ['Payment terms', `${o.payment_terms_days} days`],
        ["Vendor's ref.", o.vendor_ref], ['Status', label], ['Rates', o.prices_include_gst ? 'Prices include GST' : 'Prices exclude GST']],
      party: vendorParty(o, 'Vendor'), lines: toLines(lines, o.prices_include_gst), pricesIncludeGst: o.prices_include_gst, taxType: o.tax_type,
      totals: { rows: [['Taxable value', n(o.subtotal)], ...taxRows(o.tax_type, n(o.tax_total))], grand: ['Order total', n(o.total)] },
      notes: [o.notes && `Note: ${o.notes}`, 'Please mention this PO number on your bill and delivery challan.'],
    } };
  },

  'vendor-bill': async (_ctx, tx, id) => {
    const [b] = await tx`SELECT i.*, x.settled, x.outstanding, o.number AS po, o.warehouse_id, ${VENDOR_COLS(tx)} FROM purchase_invoices i
      JOIN purchase_invoice_balances x ON x.invoice_id = i.id JOIN vendors v ON v.id = i.vendor_id LEFT JOIN purchase_orders o ON o.id = i.order_id WHERE i.id = ${id}`;
    if (!b) return null;
    const lines = await tx`SELECT il.description, il.qty, il.rate, il.gst_rate, il.taxable, il.tax, coalesce(un.code, '') AS unit, p.hsn_code
      FROM purchase_invoice_lines il LEFT JOIN units un ON un.id = il.unit_id LEFT JOIN products p ON p.id = il.product_id WHERE il.invoice_id = ${id} ORDER BY il.description`;
    const [label] = billState(b.status, n(b.total), n(b.outstanding), b.due_date);
    return { back: `/purchases/bills/${id}`, data: {
      title: 'Purchase bill', copy: 'Our record of the vendor’s bill', business: await business(tx), branch: await warehouse(tx, b.warehouse_id, 'Received at'),
      stamp: b.status === 'cancelled' ? { text: 'CANCELLED', tone: 'red' } : b.status === 'disputed' ? { text: 'DISPUTED', tone: 'amber' } : n(b.outstanding) <= 0 ? { text: 'PAID', tone: 'green' } : undefined,
      meta: [['Our ref.', b.number], ["Vendor's bill no.", b.vendor_invoice_no], ['Bill date', date(b.invoice_date)], ['Due date', date(b.due_date)], ['PO no.', b.po],
        ['Rates', b.prices_include_gst ? 'Prices include GST' : 'Prices exclude GST']],
      party: vendorParty(b, 'Supplier'), lines: toLines(lines, b.prices_include_gst), pricesIncludeGst: b.prices_include_gst, taxType: b.tax_type,
      totals: { rows: [['Taxable value', n(b.subtotal)], ...taxRows(b.tax_type, 0, { cgst: n(b.cgst), sgst: n(b.sgst), igst: n(b.igst) }),
        ...(n(b.other_charges) ? [['Freight / other', n(b.other_charges)] as [string, number]] : []), ['Round off', n(b.round_off)]], grand: ['Bill total', n(b.total)] },
      payment: { status: label, rows: [['Paid', n(b.settled)], ['Balance due', n(b.outstanding)]] },
      notes: [b.notes && `Note: ${b.notes}`, b.status_note && `Status note: ${b.status_note}`],
    } };
  },

  'outlet-order': async (ctx, tx, id) => {
    const locs = await myLocations(tx, ctx);
    const [o] = await tx`SELECT f.*, ${OUTLET_COLS(tx)} FROM franchise_orders f JOIN outlets o ON o.id = f.outlet_id
      WHERE f.id = ${id} AND (${outletScope(tx, ctx)} OR f.warehouse_id = ANY(${locs.filter((l) => l.type === 'warehouse').map((l) => l.id)}::uuid[]))`;
    if (!o) return null;
    const rows = await tx`SELECT pr.name, pr.hsn_code, u.code AS unit, l.rate, l.gst_rate, coalesce(l.dispatched_qty, l.approved_qty, l.qty) AS qty
      FROM franchise_order_lines l JOIN products pr ON pr.id = l.product_id JOIN units u ON u.id = l.unit_id WHERE l.order_id = ${id} ORDER BY l.line_no`;
    const live = rows.filter((l) => n(l.qty) > 0);
    const t = computeTotals(live.map((l) => ({ qty: n(l.qty), rate: n(l.rate), gstRate: n(l.gst_rate) })), o.tax_type, 0, 0, o.prices_include_gst);
    const [inv] = await tx`SELECT number FROM franchise_invoices WHERE order_id = ${id} AND status <> 'cancelled'`;
    const [label] = ORDER_STATUS[o.status];
    const stage = o.dispatched_at ? 'sent' : o.status === 'approved' ? 'approved' : 'ordered';
    return { back: `/orders/${id}`, data: {
      title: o.dispatched_at ? 'Delivery challan' : 'Outlet order', business: await business(tx), branch: await warehouse(tx, o.warehouse_id, 'Supplied from (branch)'),
      stamp: ['rejected', 'cancelled'].includes(o.status) ? { text: label.toUpperCase(), tone: 'red' } : undefined,
      meta: [['Order no.', o.number], ['Order date', date(o.created_at)], ['Needed by', date(o.needed_by)], ['Sent on', date(o.dispatched_at)], ['Vehicle no.', o.vehicle_no],
        ['Status', label], ['Invoice no.', inv?.number], ['Rates', o.prices_include_gst ? 'Prices include GST' : 'Prices exclude GST']],
      party: outletParty(o, 'Ship to'), lines: toLines(live, o.prices_include_gst), pricesIncludeGst: o.prices_include_gst, taxType: o.tax_type,
      totals: { rows: [['Taxable value', t.subtotal], ...taxRows(o.tax_type, t.tax, t)], grand: ['Estimated total', t.total] },
      notes: [`Quantities ${stage}. Not a tax invoice: the invoice is raised for what reaches the outlet in good condition.`, o.notes && `Note: ${o.notes}`],
    } };
  },

  sale: async (ctx, tx, id) => {
    const [e] = await tx`SELECT e.*, ${OUTLET_COLS(tx)} FROM sales_entries e JOIN outlets o ON o.id = e.outlet_id WHERE e.id = ${id} AND ${outletScope(tx, ctx)}`;
    if (!e) return null;
    const rows = await tx`SELECT p.name, p.hsn_code, u.code AS unit, l.qty, l.rate, l.gst_rate FROM sales_lines l JOIN products p ON p.id = l.product_id
      JOIN units u ON u.id = p.stock_unit_id WHERE l.entry_id = ${id} ORDER BY p.name`;
    const outlet: PrintParty = { title: 'Outlet (branch)', name: `${e.o_name} (${e.o_code})`, lines: outletParty(e, '').lines };
    const pay: [string, number][] = ([['Cash', e.cash], ['UPI', e.upi], ['Card', e.card], ['Other / not split', e.other]] as [string, unknown][])
      .map(([k, v]) => [k, n(v)] as [string, number]).filter(([, v]) => v > 0);
    return { back: `/sales/${id}`, data: {
      title: 'Sales receipt', copy: 'Day sales summary', business: await business(tx), branch: outlet,
      stamp: e.status === 'reversed' ? { text: 'REVERSED', tone: 'red' } : undefined,
      meta: [['Entry no.', e.number], ['Sales date', date(e.business_date)], ['Source', SALES_SOURCE[e.source] ?? e.source], ['POS / file ref.', e.external_ref],
        ['Rates', e.prices_include_gst ? 'Prices include GST' : 'Prices exclude GST']],
      lines: toLines(rows, e.prices_include_gst), pricesIncludeGst: e.prices_include_gst, taxType: 'intra',
      // GST is reported on the amount after discount (stored on the entry).
      totals: { rows: [['Items total', n(e.gross)], ...(n(e.discount) ? [['Less discount', -n(e.discount)] as [string, number]] : []),
        ['Taxable value (after discount)', r2(n(e.net) - n(e.tax))], ...taxRows('intra', n(e.tax))], grand: ['Total received', n(e.net)] },
      payment: { status: e.status === 'reversed' ? 'Reversed' : 'Paid', rows: pay },
      notes: [e.notes && `Note: ${e.notes}`, e.status_note && `Reversed: ${e.status_note}`],
    } };
  },
};

/** Runs the page's gate, then loads the document. 404 when it does not exist or is outside the user's scope. */
export const loadPrintDoc = cache(async (type: string, id: string): Promise<Loaded> => {
  if (!(PRINT_TYPES as readonly string[]).includes(type) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const t = type as PrintType;
  const ctx = await GATES[t]();
  const doc = await withTenant(ctx, (tx) => LOADERS[t](ctx, tx, id));
  if (!doc) notFound();
  return doc;
});
