// Outlet sales: one posting path for manual entry, file import and the POS API.
// A sale stores what the recipes say it used (theoretical consumption); it never takes stock out,
// so an outlet can always record what it sold. Actual use comes from the stock ledger.
import type { Tx } from './db';
import { UserError } from './errors';
import { lineGst } from './gst';
import type { T } from './i18n';
import { gstInclusiveNow } from './purchasing';

export const SALES_SOURCE: Record<string, string> = { manual: 'Entered', import: 'File import', pos: 'POS' };
export const salesSource = (t: T, s: string) => t.dyn(`sales.source.${s}`, SALES_SOURCE[s] ?? s);
export const PAY_SPLIT = [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['other', 'Other / not split']] as const;
type PayKey = (typeof PAY_SPLIT)[number][0];

export type SaleInput = {
  key: string; outletId: string; businessDate: string; source: 'manual' | 'import' | 'pos'; externalRef?: string;
  lines: { productId: string; qty: number; rate?: number }[];
  discount?: number; pay?: Partial<Record<PayKey, number>>; notes?: string;
};
export type Posted = { id: string; number: string; duplicate: boolean; noRecipe: string[] };

const r2 = (n: number) => Math.round(n * 100) / 100;
export const istToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

/** Menu items an outlet can sell, with price and whether a recipe is set. */
export async function menu(tx: Tx) {
  return tx<{ id: string; name: string; sku: string; unit: string; price: string; gst_rate: string; recipe_id: string | null }[]>`
    SELECT p.id, p.name, p.sku, u.code AS unit, p.selling_price AS price, p.gst_rate, r.id AS recipe_id
    FROM products p JOIN units u ON u.id = p.stock_unit_id LEFT JOIN recipes r ON r.product_id = p.id AND r.status = 'active'
    WHERE p.is_sellable AND p.status = 'active' ORDER BY p.name`;
}

export async function postSale(tx: Tx, ctx: { tenantId: string; userId: string }, s: SaleInput): Promise<Posted> {
  const [dup] = await tx<{ id: string; number: string }[]>`
    SELECT id, number FROM sales_entries WHERE (idempotency_key = ${s.key} AND created_by = ${ctx.userId})
       OR (${s.externalRef ?? null}::text IS NOT NULL AND outlet_id = ${s.outletId} AND source = ${s.source} AND external_ref = ${s.externalRef ?? null})
    LIMIT 1`;
  if (dup) return { ...dup, duplicate: true, noRecipe: [] };

  const today = istToday();
  if (s.businessDate > today) throw new UserError('The sales date cannot be in the future.');
  const oldest = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
  if (s.businessDate < oldest) throw new UserError('Sales older than 90 days cannot be entered here. Ask Head Office.');
  if (!s.lines.length) throw new UserError('Enter at least one item sold.');
  if (s.lines.length > 300) throw new UserError('Up to 300 items in one entry.');

  // Same item twice → one line.
  const merged = new Map<string, { qty: number; rate?: number }>();
  for (const l of s.lines) {
    if (!(l.qty > 0) || l.qty > 1e6) throw new UserError('Quantities must be more than 0.');
    const m = merged.get(l.productId);
    merged.set(l.productId, { qty: (m?.qty ?? 0) + l.qty, rate: l.rate ?? m?.rate });
  }
  const items = await tx<{ id: string; name: string; selling_price: string; gst_rate: string; recipe_id: string | null }[]>`
    SELECT p.id, p.name, p.selling_price, p.gst_rate, r.id AS recipe_id FROM products p
    LEFT JOIN recipes r ON r.product_id = p.id AND r.status = 'active'
    WHERE p.id = ANY(${[...merged.keys()]}::uuid[]) AND p.is_sellable AND p.status = 'active'`;
  if (items.length !== merged.size) throw new UserError('An item is not on the menu (not sellable or inactive). Nothing was saved.');

  // Manual entry always uses the menu price; a POS or file may send the price it actually charged.
  // The business's GST mode says whether that price includes GST; amount is always what the customer paid.
  const inclusive = await gstInclusiveNow(tx, 'sales');
  const lines = items.map((p) => {
    const m = merged.get(p.id)!;
    const rate = s.source !== 'manual' && m.rate != null ? m.rate : Number(p.selling_price);
    if (!(rate >= 0) || rate > 1e6) throw new UserError(`${p.name}: price is not valid.`);
    const g = Number(p.gst_rate), t = lineGst(m.qty, r2(rate), g, inclusive);
    return { ...p, qty: m.qty, rate: r2(rate), amount: r2(t.taxable + t.tax), g, tax: t.tax };
  });
  const gross = r2(lines.reduce((a, l) => a + l.amount, 0));
  const discount = r2(s.discount ?? 0);
  if (discount < 0 || discount > gross) throw new UserError('Discount cannot be more than the sales total.');
  const net = r2(gross - discount);
  const pay = Object.fromEntries(PAY_SPLIT.map(([k]) => [k, r2(s.pay?.[k] ?? 0)])) as Record<PayKey, number>;
  const paid = r2(Object.values(pay).reduce((a, b) => a + b, 0));
  if (Object.values(pay).some((v) => v < 0)) throw new UserError('Payment amounts cannot be negative.');
  // A POS or file without a payment split puts the whole amount under "Other / not split"; a person must split it.
  if (paid === 0 && s.source !== 'manual') pay.other = net;
  else if (Math.abs(paid - net) > 0.005) throw new UserError(`Cash + UPI + card + other is ₹${paid.toFixed(2)}, but sales after discount are ₹${net.toFixed(2)}. They must match.`);
  // GST inside the discount is shared in proportion; tax is reported on the net amount.
  const tax = gross > 0 ? r2(lines.reduce((a, l) => a + l.tax, 0) * net / gross) : 0;

  const [{ n }] = await tx<{ n: string }[]>`SELECT next_number('sales_entry', 'SAL-', 5) AS n`;
  const [e] = await tx<{ id: string }[]>`
    INSERT INTO sales_entries (tenant_id, number, outlet_id, business_date, source, external_ref, gross, discount, net, tax, cash, upi, card, other, notes,
                               idempotency_key, created_by, prices_include_gst)
    VALUES (${ctx.tenantId}, ${n}, ${s.outletId}, ${s.businessDate}, ${s.source}, ${s.externalRef ?? null}, ${gross}, ${discount}, ${net}, ${tax},
            ${pay.cash}, ${pay.upi}, ${pay.card}, ${pay.other}, ${s.notes ?? ''}, ${s.key}, ${ctx.userId}, ${inclusive}) RETURNING id`;
  for (const l of lines) {
    await tx`INSERT INTO sales_lines (tenant_id, entry_id, product_id, qty, rate, amount, gst_rate, recipe_id)
             VALUES (${ctx.tenantId}, ${e.id}, ${l.id}, ${l.qty}, ${l.rate}, ${l.amount}, ${l.g}, ${l.recipe_id})`;
  }
  // Theoretical use: sold ÷ recipe yield × material qty × (1 + allowed loss), costed at the outlet's average cost
  // (or the standard purchase cost when the outlet has none).
  await tx`
    INSERT INTO sales_consumption (tenant_id, entry_id, product_id, qty, unit_cost)
    SELECT ${ctx.tenantId}, ${e.id}, rl.product_id,
           sum(sl.qty / r.yield_qty * rl.qty * rl.factor * (1 + rl.wastage_percent / 100)),
           max(coalesce(nullif(b.avg_cost, 0), m.purchase_price / coalesce(pu.factor, 1)))
    FROM sales_lines sl JOIN recipes r ON r.id = sl.recipe_id JOIN recipe_lines rl ON rl.recipe_id = r.id
    JOIN products m ON m.id = rl.product_id
    LEFT JOIN product_units pu ON pu.product_id = m.id AND pu.unit_id = m.purchase_unit_id
    LEFT JOIN stock_balances b ON b.product_id = m.id AND b.location_type = 'outlet' AND b.location_id = ${s.outletId}
    WHERE sl.entry_id = ${e.id}
    GROUP BY rl.product_id`;
  return { id: e.id, number: n, duplicate: false, noRecipe: lines.filter((l) => !l.recipe_id).map((l) => l.name) };
}

/** Cost of one menu unit from its active recipe, at standard purchase cost. */
export async function recipeCosts(tx: Tx) {
  const rows = await tx<{ product_id: string; cost: string }[]>`
    SELECT r.product_id, sum(rl.qty * rl.factor * (1 + rl.wastage_percent / 100) * m.purchase_price / coalesce(pu.factor, 1)) / r.yield_qty AS cost
    FROM recipes r JOIN recipe_lines rl ON rl.recipe_id = r.id JOIN products m ON m.id = rl.product_id
    LEFT JOIN product_units pu ON pu.product_id = m.id AND pu.unit_id = m.purchase_unit_id
    WHERE r.status = 'active' GROUP BY r.product_id, r.yield_qty`;
  return new Map(rows.map((r) => [r.product_id, Number(r.cost)]));
}

/** Section tabs for sales, consumption, recipes and import, by permission and plan. */
export function salesTabs(perms: readonly string[], features: readonly string[] | undefined, t: T) {
  const has = (f: string) => !!features?.includes(f);
  return [
    { href: '/sales', label: t('sales.tab.sales'), show: perms.includes('sales.record') || perms.includes('sales.import') },
    { href: '/sales/consumption', label: t('sales.tab.consumption'), show: has('recipes') && (perms.includes('recipes.manage') || perms.includes('inventory.view')) },
    { href: '/recipes', label: t('sales.tab.recipes'), show: has('recipes') && (perms.includes('recipes.manage') || perms.includes('products.view')) },
    { href: '/sales/import', label: t('sales.tab.import'), show: perms.includes('sales.import') },
  ].filter((t) => t.show);
}
