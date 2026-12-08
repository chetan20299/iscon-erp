// Reorder levels and suggestions.
//   Warehouses: the item's own reorder level / quantity (products.reorder_level, reorder_qty).
//   Outlets:    per outlet and item (outlet_reorder_levels, migration 0019), set by Head Office or area managers.
// Suggestions only pre-fill a form (purchase request / outlet order); nothing is saved until the user sends it.
import type { InitialLine } from '@/components/purchase-forms';
import type { Tx } from './db';
import { UserError } from './errors';
import type { T } from './i18n';
import type { CatalogItem } from './inventory';
import { outletScope } from './scope';
import type { TenantContext } from './session';
import { fmtQty } from './units';

const round4 = (n: number) => Math.round(n * 1e4) / 1e4;

/** How much to order: the reorder quantity when set, but never less than what brings stock back to the level. */
export function shortfall(qty: number, level: number, reorderQty: number | null | undefined): number {
  if (!(level > 0) || qty > level) return 0;
  return round4(Math.max(level - qty, reorderQty ?? 0));
}

/** Quantity in `factor`-sized units: whole packs for bigger units (round up), else 4 decimals. */
export const inUnit = (stockQty: number, factor: number) => (factor > 1 ? Math.ceil(round4(stockQty / factor)) : round4(stockQty / factor));

const NUM = /^\d{1,9}(\.\d{1,4})?$/;
export const MAX_LEVELS = 2000;

/**
 * Outlet reorder form → [{ productId, level, qty }]. Fields are `l:<product id>` (reorder at) and `q:<product id>`
 * (order quantity), both in the stock unit. Blank level = 0 (off); blank or 0 quantity = none. Anything else is refused.
 */
export function parseLevels(fd: FormData): { productId: string; level: number; qty: number | null }[] {
  const by = new Map<string, { level?: string; qty?: string }>();
  for (const [k, v] of fd) {
    const m = /^([lq]):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(k);
    if (!m) continue;
    const s = typeof v === 'string' ? v.trim() : null;
    if (s === null || (s !== '' && !NUM.test(s))) throw new UserError('Enter reorder levels and quantities as plain numbers (0 or more).');
    const id = m[2].toLowerCase();
    by.set(id, { ...by.get(id), [m[1] === 'l' ? 'level' : 'qty']: s });
  }
  if (by.size > MAX_LEVELS) throw new UserError(`Up to ${MAX_LEVELS} items at a time.`);
  return [...by].map(([productId, x]) => ({ productId, level: Number(x.level || 0), qty: Number(x.qty || 0) > 0 ? Number(x.qty) : null }));
}

type Level = ReturnType<typeof parseLevels>[number];

/**
 * Saves the changed levels for one outlet in the user's scope; returns how many rows changed.
 * A cleared level is saved as 0 (rows are never deleted).
 */
export async function saveOutletLevels(tx: Tx, ctx: Pick<TenantContext, 'tenantId' | 'userId' | 'role' | 'scope'>, outletId: string, levels: Level[]) {
  const [o] = await tx`SELECT o.id FROM outlets o WHERE o.id = ${outletId} AND ${outletScope(tx, ctx as TenantContext)}`;
  if (!o) throw new UserError('You can only set reorder levels for your own outlets.');
  const old = new Map((await tx`SELECT product_id, reorder_level, reorder_qty FROM outlet_reorder_levels WHERE outlet_id = ${o.id}`)
    .map((r) => [r.product_id as string, `${Number(r.reorder_level)}:${r.reorder_qty == null ? '' : Number(r.reorder_qty)}`]));
  const changed = levels.filter((l) => (old.get(l.productId) ?? '0:') !== `${l.level}:${l.qty ?? ''}`);
  if (!changed.length) return 0;
  const ids = changed.map((l) => l.productId);
  const ok = new Set((await tx`SELECT id FROM products WHERE id = ANY(${ids}::uuid[]) AND status = 'active' AND product_type <> 'finished'`).map((r) => r.id as string));
  if (ids.some((id) => !ok.has(id))) throw new UserError('One of the items cannot be stocked any more. Reload the page.');
  await tx`INSERT INTO outlet_reorder_levels ${tx(changed.map((l) => ({ tenant_id: ctx.tenantId, outlet_id: o.id as string, product_id: l.productId,
    reorder_level: l.level, reorder_qty: l.qty, updated_by: ctx.userId })))}
    ON CONFLICT (tenant_id, outlet_id, product_id) DO UPDATE
    SET reorder_level = EXCLUDED.reorder_level, reorder_qty = EXCLUDED.reorder_qty, updated_by = EXCLUDED.updated_by`;
  return changed.length;
}

/**
 * Rows (product_id, location_type, location_id, qty, reorder_level, reorder_qty, on_order) at or below their reorder level.
 * on_order (stock unit) is what is already coming, so the same need is not ordered twice:
 *   warehouse: purchase request lines not yet ordered (submitted / approved) + purchase order lines not yet received
 *              (ordered − cancelled − accepted, on orders not received / closed / cancelled / rejected);
 *   outlet:    outlet orders submitted / approved / dispatched (dispatched, else approved, else ordered qty).
 * Returns a query fragment: use it inside another query, never await it on its own.
 * Warehouses count when they hold any stock row (as before); outlets when a level is set for them.
 */
export function lowStock(tx: Tx, warehouseIds: string[], outletIds: string[]) {
  return tx`
    SELECT p.id AS product_id, 'warehouse'::text AS location_type, w.id AS location_id, coalesce(b.qty, 0) AS qty, p.reorder_level, p.reorder_qty,
      (SELECT coalesce(sum(rl.qty * CASE WHEN rl.unit_id = p.stock_unit_id THEN 1 ELSE coalesce(pu.factor, 1) END), 0)
         FROM purchase_request_lines rl JOIN purchase_requests pr ON pr.id = rl.request_id
         LEFT JOIN product_units pu ON pu.product_id = rl.product_id AND pu.unit_id = rl.unit_id
         WHERE pr.warehouse_id = w.id AND rl.product_id = p.id AND pr.status IN ('submitted','approved'))
      + (SELECT coalesce(sum(greatest(ol.qty - ol.cancelled_qty
                 - coalesce((SELECT sum(g.accepted_qty) FROM goods_receipt_lines g WHERE g.order_line_id = ol.id), 0), 0) * ol.factor), 0)
         FROM purchase_order_lines ol JOIN purchase_orders po ON po.id = ol.order_id
         WHERE po.warehouse_id = w.id AND ol.product_id = p.id AND po.status IN ('pending_approval','approved','sent','partly_received')) AS on_order
    FROM products p
    CROSS JOIN (SELECT DISTINCT location_id AS id FROM stock_balances WHERE location_type = 'warehouse' AND location_id = ANY(${warehouseIds}::uuid[])) AS w
    LEFT JOIN stock_balances b ON b.product_id = p.id AND b.location_type = 'warehouse' AND b.location_id = w.id
    WHERE p.status = 'active' AND p.product_type <> 'finished' AND p.reorder_level > 0 AND coalesce(b.qty, 0) <= p.reorder_level
    UNION ALL
    SELECT r.product_id, 'outlet'::text, r.outlet_id, coalesce(b.qty, 0), r.reorder_level, r.reorder_qty,
      (SELECT coalesce(sum(coalesce(fl.dispatched_qty, fl.approved_qty, fl.qty) * fl.factor), 0)
         FROM franchise_order_lines fl JOIN franchise_orders f ON f.id = fl.order_id
         WHERE f.outlet_id = r.outlet_id AND fl.product_id = r.product_id AND f.status IN ('submitted','approved','dispatched'))
    FROM outlet_reorder_levels r JOIN products p ON p.id = r.product_id
    LEFT JOIN stock_balances b ON b.product_id = r.product_id AND b.location_type = 'outlet' AND b.location_id = r.outlet_id
    WHERE r.outlet_id = ANY(${outletIds}::uuid[]) AND p.status = 'active' AND r.reorder_level > 0 AND coalesce(b.qty, 0) <= r.reorder_level`;
}

type LowRow = { product_id: string; qty: string; reorder_level: string; reorder_qty: string | null; on_order: string };

/** Still to order (stock unit): the shortfall less what is already coming; 0 = fully covered. */
const stillNeeded = (r: LowRow) =>
  round4(Math.max(0, shortfall(Number(r.qty), Number(r.reorder_level), r.reorder_qty == null ? null : Number(r.reorder_qty)) - Number(r.on_order)));

/**
 * Purchase request lines for a warehouse below its reorder levels: the shortfall in the preferred vendor's unit
 * (else the purchase unit), with the preferred vendor and its price when one is known.
 * The caller checks the warehouse is one of the user's.
 */
export async function warehouseSuggestion(tx: Tx, warehouseId: string, catalog: CatalogItem[], t: T): Promise<InitialLine[]> {
  const rows = await tx<(LowRow & { vendor_id: string | null; vendor_unit_id: string | null; price: string | null })[]>`
    SELECT l.product_id, l.qty, l.reorder_level, l.reorder_qty, l.on_order, vp.vendor_id, vp.unit_id AS vendor_unit_id, vp.price
    FROM (${lowStock(tx, [warehouseId], [])}) l
    LEFT JOIN LATERAL (SELECT x.vendor_id, x.unit_id, x.price FROM vendor_products x JOIN vendors v ON v.id = x.vendor_id AND v.status = 'active'
                       WHERE x.product_id = l.product_id AND x.is_preferred AND x.status = 'active' LIMIT 1) vp ON true`;
  const byId = new Map(catalog.map((c) => [c.id, c]));
  const out: InitialLine[] = [];
  for (const r of rows) {
    const p = byId.get(r.product_id);
    const need = stillNeeded(r);
    if (!p || need <= 0) continue;
    const unit = p.units.find((u) => u.id === r.vendor_unit_id) ?? p.units.find((u) => u.id === p.defaultUnitId) ?? p.units[0];
    const rate = r.price != null && unit.id === r.vendor_unit_id ? Number(r.price) : p.defaultCost * unit.factor;
    out.push({ productId: p.id, description: p.name, unitId: unit.id, qty: String(inUnit(need, unit.factor)), rate: String(round4(rate)),
      gstRate: String(p.gstRate), vendorId: r.vendor_id ?? undefined,
      hint: [t('purchasing.inStockN', { qty: `${fmtQty(r.qty)} ${p.stockUnit}` }), t('purchasing.stk.reorderAtN', { qty: fmtQty(r.reorder_level) }),
        ...(Number(r.on_order) > 0 ? [t('purchasing.stk.onOrderN', { qty: `${fmtQty(r.on_order)} ${p.stockUnit}` })] : [])].join(', ') });
  }
  return out.sort((a, b) => a.description.localeCompare(b.description));
}

/** Outlet order lines (stock unit) for an outlet below its reorder levels; only items the outlet can order. */
export async function outletSuggestion(tx: Tx, outletId: string, catalog: CatalogItem[]): Promise<{ productId: string; unitId: string; qty: string }[]> {
  const rows = await tx<LowRow[]>`SELECT l.product_id, l.qty, l.reorder_level, l.reorder_qty, l.on_order FROM (${lowStock(tx, [], [outletId])}) l`;
  const byId = new Map(catalog.map((c) => [c.id, c]));
  return rows.flatMap((r) => {
    const p = byId.get(r.product_id);
    const need = stillNeeded(r);
    if (!p || need <= 0) return [];
    const unit = p.units.find((u) => u.factor === 1) ?? p.units[0];
    return [{ productId: p.id, unitId: unit.id, qty: String(inUnit(need, unit.factor)) }];
  });
}
