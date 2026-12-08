// Reports centre: one catalogue, one runner. The screen (/reports/[name]) and the export API (/api/v1/reports/[name])
// both call runReport inside withTenant, so RLS, outlet / warehouse scope and plan rules are the same for both.
// Franchise owners and outlet staff only see their own outlets and never vendor payables or input GST.
import { z } from 'zod';
import type { Tx } from './db';
import { MOVEMENT_LABELS, inLocations, myLocations } from './inventory';
import { can } from './permissions';
import { hasFeature, type Feature } from './plans';
import { istToday } from './sales';
import { isOutletOnly, outletScope } from './scope';
import type { TenantContext } from './session';

export const ROW_CAP = 50_000;
export type ColType = 'text' | 'date' | 'money' | 'qty' | 'pct' | 'int';
export type Col = { key: string; label: string; type?: ColType };
export type Tile = { label: string; value: number | string; type?: ColType; tone?: 'red' | 'green' | 'saffron' };
export type Row = Record<string, unknown>;
export type ReportData = { columns: Col[]; rows: Row[]; tiles: Tile[]; chart?: { label: string; value: number }[]; chartTitle?: string; chartType?: ColType; truncated: boolean };
export type FilterKey = 'dates' | 'outlet' | 'warehouse' | 'vendor' | 'product' | 'days';
export type Filters = { from: string; to: string; outlet?: string; warehouse?: string; vendor?: string; product?: string; days: number };
export type Ctx = Pick<TenantContext, 'tenantId' | 'userId' | 'role' | 'scope' | 'permissions' | 'subscription'>;

export const GROUPS = ['Sales', 'Stock', 'Purchases & vendors', 'Outlet dues', 'Finance'] as const;

/** Head-office staff. Franchise owners and outlet staff (roles.outlet_only) never see vendor payables, input GST, P&L or risk. */
export const isHeadOffice = (ctx: Pick<Ctx, 'role'>) => !isOutletOnly(ctx as TenantContext);

type Out = Omit<ReportData, 'truncated'>;
type Def = {
  title: string; group: (typeof GROUPS)[number]; desc: string; advanced?: boolean; needs?: Feature;
  filters: FilterKey[]; allow?: (ctx: Ctx) => boolean;
  run: (tx: Tx, ctx: Ctx, f: Filters, limit: number) => Promise<Out>;
};

// ---------- filters ----------
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s);
const pick = <T>(s: z.ZodType<T>, v: unknown) => { const r = s.safeParse(v); return r.success ? r.data : undefined; };
export const EXPIRY_DAYS = [7, 15, 30, 60, 90];

/** Untrusted query string → safe filters. Anything invalid falls back to the default. */
export function parseFilters(sp: Record<string, string | string[] | undefined>): Filters {
  const one = (k: string) => { const v = sp[k]; return Array.isArray(v) ? v[0] : v; };
  const today = istToday();
  let from = pick(day, one('from')) ?? `${today.slice(0, 8)}01`, to = pick(day, one('to')) ?? today;
  if (from > to) [from, to] = [to, from];
  const days = Number(one('days'));
  return {
    from, to, outlet: pick(z.uuid(), one('outlet')), warehouse: pick(z.uuid(), one('warehouse')),
    vendor: pick(z.uuid(), one('vendor')), product: pick(z.uuid(), one('product')), days: EXPIRY_DAYS.includes(days) ? days : 30,
  };
}

// ---------- shared SQL pieces ----------
const opt = (v?: string) => v ?? null;
const salesWhere = (tx: Tx, ctx: Ctx, f: Filters) => tx`e.status = 'posted' AND e.business_date BETWEEN ${f.from}::date AND ${f.to}::date
  AND ${outletScope(tx, ctx as TenantContext)} AND (${opt(f.outlet)}::uuid IS NULL OR o.id = ${opt(f.outlet)}::uuid)`;
const LOC = (tx: Tx) => tx`(SELECT 'warehouse'::text AS t, id, name FROM warehouses UNION ALL SELECT 'outlet'::text, id, name FROM outlets)`;
/** Locations in the user's scope (outlet-only roles get no warehouses), narrowed by the filter. */
async function stockLocs(tx: Tx, ctx: Ctx, f: Filters) {
  const locs = await myLocations(tx, ctx as TenantContext);
  return f.warehouse || f.outlet ? locs.filter((l) => l.id === f.warehouse || l.id === f.outlet) : locs;
}
const n = (v: unknown) => Number(v ?? 0);
const sum = (rows: Row[], k: string) => rows.reduce((a, r) => a + n(r[k]), 0);
const top = (rows: Row[], label: string, value: string, k = 12) =>
  [...rows].sort((a, b) => n(b[value]) - n(a[value])).slice(0, k).map((r) => ({ label: String(r[label]), value: n(r[value]) }));
// Age buckets over b.outstanding by a.age (days since the invoice date); the caller's query names those columns.
const ageing = (tx: Tx) => tx`
  sum(b.outstanding) FILTER (WHERE a.age <= 30) AS d0_30, sum(b.outstanding) FILTER (WHERE a.age BETWEEN 31 AND 60) AS d31_60,
  sum(b.outstanding) FILTER (WHERE a.age BETWEEN 61 AND 90) AS d61_90, sum(b.outstanding) FILTER (WHERE a.age > 90) AS d90p`;
const AGE_COLS: Col[] = [
  { key: 'd0_30', label: '0–30 days', type: 'money' }, { key: 'd31_60', label: '31–60 days', type: 'money' },
  { key: 'd61_90', label: '61–90 days', type: 'money' }, { key: 'd90p', label: 'Over 90 days', type: 'money' },
];

// ---------- the reports ----------
export const REPORTS: Record<string, Def> = {
  'sales-daily': {
    title: 'Sales by day', group: 'Sales', desc: 'Daily sales, discount, GST and how customers paid.', filters: ['dates', 'outlet'],
    run: async (tx, ctx, f, limit) => {
      const rows = await tx`
        SELECT to_char(e.business_date, 'YYYY-MM-DD') AS day, count(*)::int AS entries, sum(e.gross) AS gross, sum(e.discount) AS discount,
               sum(e.net) AS net, sum(e.tax) AS tax, sum(e.cash) AS cash, sum(e.upi) AS upi, sum(e.card) AS card, sum(e.other) AS other
        FROM sales_entries e JOIN outlets o ON o.id = e.outlet_id WHERE ${salesWhere(tx, ctx, f)}
        GROUP BY e.business_date ORDER BY e.business_date LIMIT ${limit}`;
      return {
        columns: [{ key: 'day', label: 'Date', type: 'date' }, { key: 'entries', label: 'Entries', type: 'int' }, { key: 'gross', label: 'Gross', type: 'money' },
          { key: 'discount', label: 'Discount', type: 'money' }, { key: 'net', label: 'Net sales', type: 'money' }, { key: 'tax', label: 'GST inside', type: 'money' },
          { key: 'cash', label: 'Cash', type: 'money' }, { key: 'upi', label: 'UPI', type: 'money' }, { key: 'card', label: 'Card', type: 'money' }, { key: 'other', label: 'Other', type: 'money' }],
        rows,
        tiles: [{ label: 'Net sales', value: sum(rows, 'net'), type: 'money' }, { label: 'GST inside', value: sum(rows, 'tax'), type: 'money' },
          { label: 'Discount given', value: sum(rows, 'discount'), type: 'money' }, { label: 'Average per day', value: rows.length ? sum(rows, 'net') / rows.length : 0, type: 'money' }],
        chart: rows.slice(-31).map((r) => ({ label: String(r.day), value: n(r.net) })), chartTitle: 'Net sales by day', chartType: 'money',
      };
    },
  },
  'sales-outlet': {
    title: 'Sales by outlet', group: 'Sales', desc: 'Which outlet sold how much, and on how many days.', filters: ['dates', 'outlet'],
    run: async (tx, ctx, f, limit) => {
      const rows = await tx`
        SELECT o.name AS outlet, o.code, count(*)::int AS entries, count(DISTINCT e.business_date)::int AS days, sum(e.net) AS net, sum(e.tax) AS tax,
               sum(e.net) / count(DISTINCT e.business_date) AS per_day
        FROM sales_entries e JOIN outlets o ON o.id = e.outlet_id WHERE ${salesWhere(tx, ctx, f)}
        GROUP BY o.id, o.name, o.code ORDER BY sum(e.net) DESC LIMIT ${limit}`;
      return {
        columns: [{ key: 'outlet', label: 'Outlet' }, { key: 'code', label: 'Code' }, { key: 'entries', label: 'Entries', type: 'int' },
          { key: 'days', label: 'Days with sales', type: 'int' }, { key: 'net', label: 'Net sales', type: 'money' }, { key: 'tax', label: 'GST inside', type: 'money' },
          { key: 'per_day', label: 'Average per day', type: 'money' }],
        rows,
        tiles: [{ label: 'Net sales', value: sum(rows, 'net'), type: 'money' }, { label: 'Outlets with sales', value: rows.length, type: 'int' },
          { label: 'Best outlet', value: rows[0] ? String(rows[0].outlet) : '—' }],
        chart: top(rows, 'outlet', 'net'), chartTitle: 'Net sales by outlet', chartType: 'money',
      };
    },
  },
  'sales-items': {
    title: 'Item-wise sales', group: 'Sales', desc: 'Quantity and value sold for each menu item.', filters: ['dates', 'outlet', 'product'],
    run: async (tx, ctx, f, limit) => {
      const rows = await tx`
        SELECT p.name AS item, p.sku, u.code AS unit, sum(l.qty) AS qty, sum(l.amount) AS amount,
               sum(l.amount) * 100 / nullif(sum(sum(l.amount)) OVER (), 0) AS share
        FROM sales_lines l JOIN sales_entries e ON e.id = l.entry_id JOIN outlets o ON o.id = e.outlet_id
        JOIN products p ON p.id = l.product_id JOIN units u ON u.id = p.stock_unit_id
        WHERE ${salesWhere(tx, ctx, f)} AND (${opt(f.product)}::uuid IS NULL OR p.id = ${opt(f.product)}::uuid)
        GROUP BY p.id, p.name, p.sku, u.code ORDER BY sum(l.amount) DESC LIMIT ${limit}`;
      return {
        columns: [{ key: 'item', label: 'Item' }, { key: 'sku', label: 'SKU' }, { key: 'qty', label: 'Qty sold', type: 'qty' }, { key: 'unit', label: 'Unit' },
          { key: 'amount', label: 'Sales (menu price)', type: 'money' }, { key: 'share', label: 'Share', type: 'pct' }],
        rows,
        tiles: [{ label: 'Sales (before discount)', value: sum(rows, 'amount'), type: 'money' }, { label: 'Items sold', value: rows.length, type: 'int' },
          { label: 'Top item', value: rows[0] ? String(rows[0].item) : '—' }],
        chart: top(rows, 'item', 'amount'), chartTitle: 'Top items', chartType: 'money',
      };
    },
  },
  'payment-modes': {
    title: 'Payment mode split', group: 'Sales', desc: 'Cash, UPI, card and not-split money received.', filters: ['dates', 'outlet'],
    run: async (tx, ctx, f) => {
      const [s] = await tx`SELECT coalesce(sum(e.cash), 0) AS cash, coalesce(sum(e.upi), 0) AS upi, coalesce(sum(e.card), 0) AS card, coalesce(sum(e.other), 0) AS other
        FROM sales_entries e JOIN outlets o ON o.id = e.outlet_id WHERE ${salesWhere(tx, ctx, f)}`;
      const total = n(s.cash) + n(s.upi) + n(s.card) + n(s.other);
      const rows = ([['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['other', 'Other / not split']] as const)
        .map(([k, mode]) => ({ mode, amount: n(s[k]), share: total ? n(s[k]) * 100 / total : 0 }));
      return {
        columns: [{ key: 'mode', label: 'Paid by' }, { key: 'amount', label: 'Amount', type: 'money' }, { key: 'share', label: 'Share', type: 'pct' }],
        rows,
        tiles: [{ label: 'Money received', value: total, type: 'money' }, { label: 'Not split', value: n(s.other), type: 'money', tone: n(s.other) ? 'saffron' : 'green' }],
        chart: rows.map((r) => ({ label: r.mode, value: r.amount })), chartTitle: 'Money by payment mode', chartType: 'money',
      };
    },
  },
  'item-margin': {
    title: 'Item margin (recipe cost)', group: 'Sales', advanced: true, needs: 'recipes', filters: ['dates', 'outlet', 'product'],
    desc: 'Sales without GST against material cost from the recipe used that day (standard purchase price).',
    run: async (tx, ctx, f, limit) => {
      const rows = await tx`
        WITH l AS (
          SELECT l.product_id, l.qty, l.recipe_id,
                 l.amount * CASE WHEN e.gross > 0 THEN e.net / e.gross ELSE 0 END * 100 / (100 + l.gst_rate) AS ex_gst
          FROM sales_lines l JOIN sales_entries e ON e.id = l.entry_id JOIN outlets o ON o.id = e.outlet_id
          WHERE ${salesWhere(tx, ctx, f)} AND (${opt(f.product)}::uuid IS NULL OR l.product_id = ${opt(f.product)}::uuid)),
        rc AS (
          SELECT r.id, r.yield_qty, sum(rl.qty * rl.factor * (1 + rl.wastage_percent / 100) * m.purchase_price / coalesce(pu.factor, 1)) AS batch_cost
          FROM recipes r JOIN recipe_lines rl ON rl.recipe_id = r.id JOIN products m ON m.id = rl.product_id
          LEFT JOIN product_units pu ON pu.product_id = m.id AND pu.unit_id = m.purchase_unit_id
          WHERE r.id IN (SELECT recipe_id FROM l) GROUP BY r.id, r.yield_qty),
        g AS (
          SELECT l.product_id, sum(l.qty) AS qty, sum(l.ex_gst) AS sales,
                 CASE WHEN bool_and(rc.id IS NOT NULL) THEN sum(l.qty / rc.yield_qty * rc.batch_cost) END AS cost
          FROM l LEFT JOIN rc ON rc.id = l.recipe_id GROUP BY l.product_id)
        SELECT p.name AS item, g.qty, g.sales, g.cost, g.sales - g.cost AS margin, (g.sales - g.cost) * 100 / nullif(g.sales, 0) AS margin_pct,
               CASE WHEN g.cost IS NULL THEN 'No recipe' ELSE 'Yes' END AS recipe
        FROM g JOIN products p ON p.id = g.product_id ORDER BY g.sales DESC LIMIT ${limit}`;
      const costed = rows.filter((r) => r.cost != null), sales = sum(costed, 'sales'), margin = sum(costed, 'margin');
      return {
        columns: [{ key: 'item', label: 'Item' }, { key: 'qty', label: 'Qty sold', type: 'qty' }, { key: 'sales', label: 'Sales without GST', type: 'money' },
          { key: 'cost', label: 'Material cost', type: 'money' }, { key: 'margin', label: 'Margin', type: 'money' }, { key: 'margin_pct', label: 'Margin %', type: 'pct' },
          { key: 'recipe', label: 'Recipe' }],
        rows,
        tiles: [{ label: 'Sales without GST', value: sum(rows, 'sales'), type: 'money' }, { label: 'Material cost', value: sum(costed, 'cost'), type: 'money' },
          { label: 'Margin %', value: sales ? margin * 100 / sales : 0, type: 'pct' },
          { label: 'Items without recipe', value: rows.length - costed.length, type: 'int', tone: rows.length - costed.length ? 'red' : 'green' }],
        chart: top(costed, 'item', 'margin'), chartTitle: 'Margin by item', chartType: 'money',
      };
    },
  },

  'stock-on-hand': {
    title: 'Stock on hand and value', group: 'Stock', desc: 'What is in stock now at each place, at average cost.', filters: ['warehouse', 'outlet', 'product'],
    allow: (ctx) => can(ctx.permissions, 'inventory.view'),
    run: async (tx, ctx, f, limit) => {
      const locs = await stockLocs(tx, ctx, f);
      const where = tx`b.qty > 0 AND ${inLocations(tx, locs, 'b')} AND (${opt(f.product)}::uuid IS NULL OR b.product_id = ${opt(f.product)}::uuid)`;
      const rows = await tx`
        SELECT loc.name AS location, CASE b.location_type WHEN 'warehouse' THEN 'Warehouse' ELSE 'Outlet' END AS kind, p.name AS product, p.sku,
               b.qty, u.code AS unit, b.avg_cost, round(b.qty * b.avg_cost, 2) AS value
        FROM stock_balances b JOIN products p ON p.id = b.product_id JOIN units u ON u.id = p.stock_unit_id
        JOIN ${LOC(tx)} loc ON loc.t = b.location_type AND loc.id = b.location_id
        WHERE ${where} ORDER BY loc.name, p.name LIMIT ${limit}`;
      const byLoc = await tx`
        SELECT loc.name AS location, sum(b.qty * b.avg_cost) AS value, count(*)::int AS lines FROM stock_balances b
        JOIN ${LOC(tx)} loc ON loc.t = b.location_type AND loc.id = b.location_id WHERE ${where} GROUP BY loc.name`;
      return {
        columns: [{ key: 'location', label: 'Location' }, { key: 'kind', label: 'Type' }, { key: 'product', label: 'Product' }, { key: 'sku', label: 'SKU' },
          { key: 'qty', label: 'Qty', type: 'qty' }, { key: 'unit', label: 'Unit' }, { key: 'avg_cost', label: 'Average cost', type: 'money' }, { key: 'value', label: 'Value', type: 'money' }],
        rows,
        tiles: [{ label: 'Stock value', value: sum(byLoc, 'value'), type: 'money' }, { label: 'Item lines', value: sum(byLoc, 'lines'), type: 'int' },
          { label: 'Locations', value: byLoc.length, type: 'int' }],
        chart: top(byLoc, 'location', 'value'), chartTitle: 'Stock value by location', chartType: 'money',
      };
    },
  },
  'stock-movements': {
    title: 'Stock movement register', group: 'Stock', advanced: true, desc: 'Every stock in, out, transfer, wastage and correction line.',
    filters: ['dates', 'warehouse', 'outlet', 'product'], allow: (ctx) => can(ctx.permissions, 'inventory.view'),
    run: async (tx, ctx, f, limit) => {
      const locs = await stockLocs(tx, ctx, f);
      const rows = await tx`
        SELECT to_char(l.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') AS at, m.number, m.movement_type AS type, loc.name AS location,
               p.name AS product, l.qty, u.code AS unit, l.unit_cost, l.value, coalesce(m.reason, '') AS reason,
               sum(l.value) FILTER (WHERE l.qty > 0) OVER () AS in_value, sum(-l.value) FILTER (WHERE l.qty < 0) OVER () AS out_value, count(*) OVER () AS total_count
        FROM stock_ledger l JOIN stock_movements m ON m.id = l.movement_id JOIN products p ON p.id = l.product_id JOIN units u ON u.id = p.stock_unit_id
        JOIN ${LOC(tx)} loc ON loc.t = l.location_type AND loc.id = l.location_id
        WHERE ${inLocations(tx, locs, 'l')} AND (l.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN ${f.from}::date AND ${f.to}::date
          AND (${opt(f.product)}::uuid IS NULL OR l.product_id = ${opt(f.product)}::uuid)
        ORDER BY l.id LIMIT ${limit}`;
      for (const r of rows) r.type = MOVEMENT_LABELS[r.type as string] ?? r.type;
      return {
        columns: [{ key: 'at', label: 'Date and time' }, { key: 'number', label: 'Entry' }, { key: 'type', label: 'Type' }, { key: 'location', label: 'Location' },
          { key: 'product', label: 'Product' }, { key: 'qty', label: 'Qty (+ in / − out)', type: 'qty' }, { key: 'unit', label: 'Unit' },
          { key: 'unit_cost', label: 'Unit cost', type: 'money' }, { key: 'value', label: 'Value', type: 'money' }, { key: 'reason', label: 'Reason' }],
        rows,
        tiles: [{ label: 'Lines', value: n(rows[0]?.total_count), type: 'int' }, { label: 'Value in', value: n(rows[0]?.in_value), type: 'money' },
          { label: 'Value out', value: n(rows[0]?.out_value), type: 'money' }],
      };
    },
  },
  expiry: {
    title: 'Expiry and near-expiry batches', group: 'Stock', advanced: true, desc: 'Batches in stock that have expired or expire soon.',
    filters: ['days', 'warehouse', 'outlet', 'product'], allow: (ctx) => can(ctx.permissions, 'inventory.view'),
    run: async (tx, ctx, f, limit) => {
      const locs = await stockLocs(tx, ctx, f), today = istToday();
      const rows = await tx`
        SELECT p.name AS product, sb.batch_no, loc.name AS location, to_char(sb.expiry_date, 'YYYY-MM-DD') AS expiry, (sb.expiry_date - ${today}::date) AS days_left,
               bb.qty, u.code AS unit, round(bb.qty * coalesce(b.avg_cost, 0), 2) AS value,
               CASE WHEN sb.expiry_date < ${today}::date THEN 'Expired' ELSE 'Expires soon' END AS status
        FROM stock_batch_balances bb JOIN stock_batches sb ON sb.id = bb.batch_id JOIN products p ON p.id = sb.product_id JOIN units u ON u.id = p.stock_unit_id
        LEFT JOIN stock_balances b ON b.product_id = sb.product_id AND b.location_type = bb.location_type AND b.location_id = bb.location_id
        JOIN ${LOC(tx)} loc ON loc.t = bb.location_type AND loc.id = bb.location_id
        WHERE bb.qty > 0 AND sb.expiry_date IS NOT NULL AND sb.expiry_date <= ${today}::date + ${f.days}::int AND ${inLocations(tx, locs, 'bb')}
          AND (${opt(f.product)}::uuid IS NULL OR sb.product_id = ${opt(f.product)}::uuid)
        ORDER BY sb.expiry_date, p.name LIMIT ${limit}`;
      const expired = rows.filter((r) => n(r.days_left) < 0);
      return {
        columns: [{ key: 'product', label: 'Product' }, { key: 'batch_no', label: 'Batch' }, { key: 'location', label: 'Location' }, { key: 'expiry', label: 'Expiry', type: 'date' },
          { key: 'days_left', label: 'Days left', type: 'int' }, { key: 'qty', label: 'Qty', type: 'qty' }, { key: 'unit', label: 'Unit' },
          { key: 'value', label: 'Value', type: 'money' }, { key: 'status', label: 'Status' }],
        rows,
        tiles: [{ label: 'Expired value', value: sum(expired, 'value'), type: 'money', tone: expired.length ? 'red' : 'green' },
          { label: `Expiring in ${f.days} days`, value: sum(rows, 'value') - sum(expired, 'value'), type: 'money', tone: 'saffron' },
          { label: 'Batches', value: rows.length, type: 'int' }],
      };
    },
  },
  wastage: {
    title: 'Wastage', group: 'Stock', advanced: true, desc: 'Stock thrown away, by place, item and reason (reversed entries left out).',
    filters: ['dates', 'warehouse', 'outlet', 'product'], allow: (ctx) => can(ctx.permissions, 'inventory.view'),
    run: async (tx, ctx, f, limit) => {
      const locs = await stockLocs(tx, ctx, f);
      const rows = await tx`
        SELECT to_char(m.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day, m.number, loc.name AS location, p.name AS product,
               abs(l.qty) AS qty, u.code AS unit, abs(l.value) AS value, coalesce(m.reason, '') AS reason,
               sum(abs(l.value)) OVER () AS total_value, count(*) OVER () AS total_count
        FROM stock_movements m JOIN stock_ledger l ON l.movement_id = m.id JOIN products p ON p.id = l.product_id JOIN units u ON u.id = p.stock_unit_id
        JOIN ${LOC(tx)} loc ON loc.t = l.location_type AND loc.id = l.location_id
        WHERE m.movement_type = 'wastage' AND NOT EXISTS (SELECT 1 FROM stock_movements r WHERE r.reverses_movement_id = m.id)
          AND ${inLocations(tx, locs, 'l')} AND (m.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN ${f.from}::date AND ${f.to}::date
          AND (${opt(f.product)}::uuid IS NULL OR l.product_id = ${opt(f.product)}::uuid)
        ORDER BY m.created_at, l.id LIMIT ${limit}`;
      const byItem = new Map<string, number>();
      for (const r of rows) byItem.set(String(r.product), (byItem.get(String(r.product)) ?? 0) + n(r.value));
      return {
        columns: [{ key: 'day', label: 'Date', type: 'date' }, { key: 'number', label: 'Entry' }, { key: 'location', label: 'Location' }, { key: 'product', label: 'Product' },
          { key: 'qty', label: 'Qty', type: 'qty' }, { key: 'unit', label: 'Unit' }, { key: 'value', label: 'Value', type: 'money' }, { key: 'reason', label: 'Reason' }],
        rows,
        tiles: [{ label: 'Wastage value', value: n(rows[0]?.total_value), type: 'money', tone: rows.length ? 'red' : 'green' },
          { label: 'Entries', value: n(rows[0]?.total_count), type: 'int' }],
        chart: [...byItem].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([label, value]) => ({ label, value })), chartTitle: 'Wastage value by item', chartType: 'money',
      };
    },
  },

  'purchase-register': {
    title: 'Purchase register', group: 'Purchases & vendors', needs: 'purchases', desc: 'Vendor bills with GST split and what is still unpaid.',
    filters: ['dates', 'vendor'], allow: (ctx) => isHeadOffice(ctx) && (can(ctx.permissions, 'payments.view') || can(ctx.permissions, 'purchase.request')),
    run: async (tx, _ctx, f, limit) => {
      const rows = await tx`
        SELECT to_char(i.invoice_date, 'YYYY-MM-DD') AS date, i.number, i.vendor_invoice_no, v.name AS vendor, i.subtotal, i.cgst, i.sgst, i.igst,
               i.other_charges, i.total, b.outstanding, CASE i.status WHEN 'open' THEN 'Open' WHEN 'disputed' THEN 'Disputed' ELSE 'Cancelled' END AS status,
               sum(i.total) FILTER (WHERE i.status <> 'cancelled') OVER () AS t_total, sum(i.cgst + i.sgst + i.igst) FILTER (WHERE i.status <> 'cancelled') OVER () AS t_gst,
               sum(b.outstanding) OVER () AS t_out, count(*) OVER () AS total_count
        FROM purchase_invoices i JOIN purchase_invoice_balances b ON b.invoice_id = i.id JOIN vendors v ON v.id = i.vendor_id
        WHERE i.invoice_date BETWEEN ${f.from}::date AND ${f.to}::date AND (${opt(f.vendor)}::uuid IS NULL OR i.vendor_id = ${opt(f.vendor)}::uuid)
        ORDER BY i.invoice_date, i.number LIMIT ${limit}`;
      return {
        columns: [{ key: 'date', label: 'Bill date', type: 'date' }, { key: 'number', label: 'Our ref' }, { key: 'vendor_invoice_no', label: 'Vendor bill no.' },
          { key: 'vendor', label: 'Vendor' }, { key: 'subtotal', label: 'Taxable', type: 'money' }, { key: 'cgst', label: 'CGST', type: 'money' },
          { key: 'sgst', label: 'SGST', type: 'money' }, { key: 'igst', label: 'IGST', type: 'money' }, { key: 'other_charges', label: 'Other charges', type: 'money' },
          { key: 'total', label: 'Bill total', type: 'money' }, { key: 'outstanding', label: 'Unpaid', type: 'money' }, { key: 'status', label: 'Status' }],
        rows,
        tiles: [{ label: 'Purchases', value: n(rows[0]?.t_total), type: 'money' }, { label: 'GST paid (input)', value: n(rows[0]?.t_gst), type: 'money' },
          { label: 'Still unpaid', value: n(rows[0]?.t_out), type: 'money', tone: n(rows[0]?.t_out) ? 'saffron' : 'green' }, { label: 'Bills', value: n(rows[0]?.total_count), type: 'int' }],
      };
    },
  },
  'vendor-ageing': {
    title: 'Vendor ageing (what we owe)', group: 'Purchases & vendors', advanced: true, needs: 'payments', desc: 'Unpaid vendor bills by age, overdue amount and unused advances.',
    filters: ['vendor'], allow: (ctx) => isHeadOffice(ctx) && can(ctx.permissions, 'payments.view'),
    run: async (tx, _ctx, f, limit) => {
      const today = istToday();
      const rows = await tx`
        WITH bills AS (
          SELECT i.vendor_id, ${ageing(tx)}, sum(b.outstanding) AS outstanding,
                 sum(b.outstanding) FILTER (WHERE i.due_date < ${today}::date) AS overdue
          FROM purchase_invoices i JOIN purchase_invoice_balances b ON b.invoice_id = i.id, LATERAL (SELECT ${today}::date - i.invoice_date AS age) a
          WHERE i.status <> 'cancelled' AND b.outstanding <> 0 GROUP BY i.vendor_id),
        adv AS (SELECT vendor_id, sum(unallocated) AS advance FROM vendor_payment_balances GROUP BY vendor_id HAVING sum(unallocated) > 0),
        led AS (SELECT vendor_id, sum(amount) AS balance FROM vendor_ledger GROUP BY vendor_id)
        SELECT v.name AS vendor, bills.d0_30, bills.d31_60, bills.d61_90, bills.d90p, bills.outstanding, bills.overdue, adv.advance, led.balance
        FROM vendors v LEFT JOIN bills ON bills.vendor_id = v.id LEFT JOIN adv ON adv.vendor_id = v.id LEFT JOIN led ON led.vendor_id = v.id
        WHERE (bills.vendor_id IS NOT NULL OR adv.vendor_id IS NOT NULL OR coalesce(led.balance, 0) <> 0)
          AND (${opt(f.vendor)}::uuid IS NULL OR v.id = ${opt(f.vendor)}::uuid)
        ORDER BY coalesce(bills.overdue, 0) DESC, coalesce(bills.outstanding, 0) DESC, v.name LIMIT ${limit}`;
      return {
        columns: [{ key: 'vendor', label: 'Vendor' }, ...AGE_COLS, { key: 'outstanding', label: 'Unpaid bills', type: 'money' },
          { key: 'overdue', label: 'Overdue', type: 'money' }, { key: 'advance', label: 'Advance (unused)', type: 'money' }, { key: 'balance', label: 'Ledger balance', type: 'money' }],
        rows,
        tiles: [{ label: 'We owe vendors', value: sum(rows, 'outstanding'), type: 'money' }, { label: 'Overdue', value: sum(rows, 'overdue'), type: 'money', tone: sum(rows, 'overdue') ? 'red' : 'green' },
          { label: 'Over 90 days', value: sum(rows, 'd90p'), type: 'money' }, { label: 'Advance with vendors', value: sum(rows, 'advance'), type: 'money' }],
        chart: top(rows, 'vendor', 'outstanding'), chartTitle: 'Unpaid by vendor', chartType: 'money',
      };
    },
  },

  'outlet-dues-ageing': {
    title: 'Outlet dues ageing', group: 'Outlet dues', needs: 'franchise_ordering', desc: 'What outlets owe for material, by age of the invoice.', filters: ['outlet'],
    allow: (ctx) => can(ctx.permissions, 'payments.view') || can(ctx.permissions, 'orders.place'),
    run: async (tx, ctx, f, limit) => {
      const today = istToday();
      const rows = await tx`
        WITH inv AS (
          SELECT i.outlet_id, ${ageing(tx)}, sum(b.outstanding) AS outstanding,
                 sum(b.outstanding) FILTER (WHERE i.due_date < ${today}::date) AS overdue
          FROM franchise_invoices i JOIN franchise_invoice_balances b ON b.invoice_id = i.id, LATERAL (SELECT ${today}::date - i.invoice_date AS age) a
          WHERE i.status <> 'cancelled' AND b.outstanding <> 0 GROUP BY i.outlet_id),
        adv AS (SELECT p.outlet_id, sum(b.unallocated) AS advance FROM franchise_payments p JOIN franchise_payment_balances b ON b.payment_id = p.id
                GROUP BY p.outlet_id HAVING sum(b.unallocated) > 0),
        led AS (SELECT outlet_id, sum(amount) AS balance FROM outlet_ledger GROUP BY outlet_id)
        SELECT o.name AS outlet, o.code, inv.d0_30, inv.d31_60, inv.d61_90, inv.d90p, inv.outstanding, inv.overdue, adv.advance, led.balance
        FROM outlets o LEFT JOIN inv ON inv.outlet_id = o.id LEFT JOIN adv ON adv.outlet_id = o.id LEFT JOIN led ON led.outlet_id = o.id
        WHERE ${outletScope(tx, ctx as TenantContext)} AND (inv.outlet_id IS NOT NULL OR adv.outlet_id IS NOT NULL OR coalesce(led.balance, 0) <> 0)
          AND (${opt(f.outlet)}::uuid IS NULL OR o.id = ${opt(f.outlet)}::uuid)
        ORDER BY coalesce(inv.overdue, 0) DESC, coalesce(inv.outstanding, 0) DESC, o.name LIMIT ${limit}`;
      return {
        columns: [{ key: 'outlet', label: 'Outlet' }, { key: 'code', label: 'Code' }, ...AGE_COLS, { key: 'outstanding', label: 'Unpaid invoices', type: 'money' },
          { key: 'overdue', label: 'Overdue', type: 'money' }, { key: 'advance', label: 'Advance (unused)', type: 'money' }, { key: 'balance', label: 'Ledger balance', type: 'money' }],
        rows,
        tiles: [{ label: 'Outlets owe', value: sum(rows, 'outstanding'), type: 'money' }, { label: 'Overdue', value: sum(rows, 'overdue'), type: 'money', tone: sum(rows, 'overdue') ? 'red' : 'green' },
          { label: 'Over 90 days', value: sum(rows, 'd90p'), type: 'money' }, { label: 'Advance received', value: sum(rows, 'advance'), type: 'money' }],
        chart: top(rows, 'outlet', 'outstanding'), chartTitle: 'Unpaid by outlet', chartType: 'money',
      };
    },
  },

  'gst-summary': {
    title: 'GST summary', group: 'Finance', advanced: true, filters: ['dates'],
    desc: 'Output GST (outlet sales and franchise invoices) and input GST (vendor bills), by month and rate.',
    allow: (ctx) => isHeadOffice(ctx) && can(ctx.permissions, 'payments.view'),
    run: async (tx, ctx, f, limit) => {
      const rows = await tx`
        WITH s AS (
          SELECT date_trunc('month', e.business_date) AS m, l.gst_rate AS r, sum(l.amount * CASE WHEN e.gross > 0 THEN e.net / e.gross ELSE 0 END) AS incl
          FROM sales_lines l JOIN sales_entries e ON e.id = l.entry_id JOIN outlets o ON o.id = e.outlet_id WHERE ${salesWhere(tx, ctx, f)} GROUP BY 1, 2),
        fi AS (
          SELECT date_trunc('month', i.invoice_date) AS m, l.gst_rate AS r, sum(l.taxable) AS taxable, sum(l.tax) AS tax
          FROM franchise_invoice_lines l JOIN franchise_invoices i ON i.id = l.invoice_id
          WHERE i.status <> 'cancelled' AND i.invoice_date BETWEEN ${f.from}::date AND ${f.to}::date GROUP BY 1, 2),
        pi AS (
          SELECT date_trunc('month', i.invoice_date) AS m, l.gst_rate AS r, sum(l.taxable) AS taxable, sum(l.tax) AS tax
          FROM purchase_invoice_lines l JOIN purchase_invoices i ON i.id = l.invoice_id
          WHERE i.status <> 'cancelled' AND i.invoice_date BETWEEN ${f.from}::date AND ${f.to}::date GROUP BY 1, 2),
        k AS (SELECT m, r FROM s UNION SELECT m, r FROM fi UNION SELECT m, r FROM pi),
        x AS (
          SELECT k.m, k.r, round(coalesce(s.incl * 100 / (100 + k.r), 0), 2) AS sales_taxable,
                 round(coalesce(s.incl - s.incl * 100 / (100 + k.r), 0), 2) AS sales_gst,
                 coalesce(fi.taxable, 0) AS fi_taxable, coalesce(fi.tax, 0) AS fi_gst, coalesce(pi.taxable, 0) AS pi_taxable, coalesce(pi.tax, 0) AS input_gst
          FROM k LEFT JOIN s ON s.m = k.m AND s.r = k.r LEFT JOIN fi ON fi.m = k.m AND fi.r = k.r LEFT JOIN pi ON pi.m = k.m AND pi.r = k.r)
        SELECT to_char(m, 'YYYY-MM') AS month, r AS rate, sales_taxable, sales_gst, fi_taxable, fi_gst, sales_gst + fi_gst AS output_gst,
               pi_taxable, input_gst, sales_gst + fi_gst - input_gst AS net_gst
        FROM x ORDER BY m, r LIMIT ${limit}`;
      return {
        columns: [{ key: 'month', label: 'Month' }, { key: 'rate', label: 'GST rate', type: 'pct' },
          { key: 'sales_taxable', label: 'Outlet sales taxable', type: 'money' }, { key: 'sales_gst', label: 'Outlet sales GST', type: 'money' },
          { key: 'fi_taxable', label: 'Franchise invoices taxable', type: 'money' }, { key: 'fi_gst', label: 'Franchise invoices GST', type: 'money' },
          { key: 'output_gst', label: 'Output GST', type: 'money' }, { key: 'pi_taxable', label: 'Purchases taxable', type: 'money' },
          { key: 'input_gst', label: 'Input GST', type: 'money' }, { key: 'net_gst', label: 'Net GST', type: 'money' }],
        rows,
        tiles: [{ label: 'Output GST', value: sum(rows, 'output_gst'), type: 'money' }, { label: 'Input GST', value: sum(rows, 'input_gst'), type: 'money' },
          { label: 'Net GST (output − input)', value: sum(rows, 'net_gst'), type: 'money', tone: sum(rows, 'net_gst') > 0 ? 'saffron' : 'green' }],
      };
    },
  },
};

// ---------- access and running ----------
export type Access = { ok: true } | { ok: false; reason: 'not_found' | 'forbidden' } | { ok: false; reason: 'plan'; feature: Feature };

/** Permission (reports.view + the report's own rule) and plan check. Use before running or listing a report. */
export function reportAccess(ctx: Ctx, name: string): Access {
  const def = Object.hasOwn(REPORTS, name) ? REPORTS[name] : undefined;
  if (!def) return { ok: false, reason: 'not_found' };
  if (!can(ctx.permissions, 'reports.view') || (def.allow && !def.allow(ctx))) return { ok: false, reason: 'forbidden' };
  const f = ctx.subscription?.features;
  for (const feature of ['reports_basic', ...(def.advanced ? ['reports_advanced'] : []), ...(def.needs ? [def.needs] : [])] as Feature[]) {
    if (!hasFeature(f, feature)) return { ok: false, reason: 'plan', feature };
  }
  return { ok: true };
}

const NUMERIC = new Set<ColType>(['money', 'qty', 'pct', 'int']);
/** Runs a report the caller has already passed through reportAccess. Fetches one extra row to tell if the cap cut it. */
export async function runReport(tx: Tx, ctx: Ctx, name: string, f: Filters, limit = ROW_CAP): Promise<ReportData> {
  const out = await REPORTS[name].run(tx, ctx, f, limit + 1);
  const truncated = out.rows.length > limit;
  const num = out.columns.filter((c) => c.type && NUMERIC.has(c.type)).map((c) => c.key);
  const rows = out.rows.slice(0, limit).map((r) => {
    const o: Row = {};
    for (const c of out.columns) o[c.key] = num.includes(c.key) && r[c.key] != null ? Number(r[c.key]) : r[c.key] ?? null;
    return o;
  });
  return { ...out, rows, truncated };
}

/** Plain cell value for exports: numbers stay numbers (rounded), the rest becomes text. */
export function exportCell(v: unknown, type?: ColType): string | number | null {
  if (v == null) return null;
  if (type && NUMERIC.has(type)) return Math.round(Number(v) * 10000) / 10000;
  return String(v);
}
