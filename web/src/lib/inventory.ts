// Inventory: locations a user may act on, the product catalogue for stock forms, and one posting routine.
// All stock changes go through stock_post() in the database (see migrations/0006_inventory.sql).
import type { Tx } from './db';
import { UserError } from './errors';
import { fmtQty } from './units';
import { can } from './permissions';
import { isOutletOnly, outletScope, warehouseScope } from './scope';
import type { TenantContext } from './session';

export type LocType = 'warehouse' | 'outlet';
export type Location = { key: string; type: LocType; id: string; name: string; code: string };
export const locKey = (type: LocType, id: string) => `${type}:${id}`;
export function parseLocKey(key: string): { type: LocType; id: string } | null {
  const m = /^(warehouse|outlet):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(key);
  return m ? { type: m[1] as LocType, id: m[2] } : null;
}

export const MOVEMENT_LABELS: Record<string, string> = {
  grn: 'Goods received', purchase_return: 'Returned to vendor', dispatch: 'Sent to outlet', order_receipt: 'Received from warehouse',
  opening: 'Opening stock', stock_in: 'Stock in', issue: 'Used / issued', wastage: 'Wastage', transfer: 'Transfer',
  adjustment: 'Adjustment', count: 'Stock count', reversal: 'Reversal',
};
export const MOVEMENT_PREFIX: Record<string, string> = {
  grn: 'GRN-', purchase_return: 'PRT-', dispatch: 'DSP-', order_receipt: 'RCV-', opening: 'OPN-', stock_in: 'IN-', issue: 'USE-', wastage: 'WST-', transfer: 'TRF-', adjustment: 'ADJ-', count: 'CNT-', reversal: 'REV-',
};
export const TYPE_TONE: Record<string, 'green' | 'red' | 'blue' | 'amber' | 'gray'> = {
  grn: 'green', purchase_return: 'red', dispatch: 'blue', order_receipt: 'green',
  opening: 'green', stock_in: 'green', issue: 'gray', wastage: 'red', transfer: 'blue', adjustment: 'amber', count: 'amber', reversal: 'gray',
};
export const TYPE_ICON: Record<string, 'stockIn' | 'stockOut' | 'trash' | 'transfer' | 'adjust' | 'count' | 'refresh' | 'truck'> = {
  grn: 'truck', purchase_return: 'stockOut', dispatch: 'truck', order_receipt: 'stockIn',
  opening: 'stockIn', stock_in: 'stockIn', issue: 'stockOut', wastage: 'trash', transfer: 'transfer', adjustment: 'adjust', count: 'count', reversal: 'refresh',
};
export const TONE_BG: Record<string, string> = {
  green: 'bg-emerald-50 text-emerald-700', red: 'bg-red-50 text-red-700', blue: 'bg-sky-50 text-sky-700', amber: 'bg-saffron-50 text-saffron-700', gray: 'bg-stone-100 text-stone-600',
};

/** Movements a person enters by hand. Only these may be reversed: the rest are tied to a GRN, PO or order. */
export const MANUAL_MOVEMENTS = ['opening', 'stock_in', 'issue', 'wastage', 'transfer', 'adjustment', 'count'];

export const WASTAGE_REASONS = ['Spoiled / gone bad', 'Expired', 'Spilled or dropped', 'Burnt / over-cooked', 'Damaged packing', 'Returned by customer', 'Other'];
export const ISSUE_REASONS = ['Used in kitchen / production', 'Staff meal', 'Sample / tasting', 'Given to another unit (not tracked)', 'Other'];
export const ADJUST_REASONS = ['Found extra stock', 'Entry mistake correction', 'Damaged', 'Theft / missing', 'Opening balance correction', 'Other'];

/** Warehouses and outlets the user can work with (scope rules from lib/scope). */
export async function myLocations(tx: Tx, ctx: TenantContext): Promise<Location[]> {
  const w = await tx<{ id: string; name: string; code: string }[]>`
    SELECT w.id, w.name, w.code FROM warehouses w WHERE w.status = 'active' AND ${warehouseScope(tx, ctx)} ORDER BY w.name`;
  const o = await tx<{ id: string; name: string; code: string }[]>`
    SELECT o.id, o.name, o.code FROM outlets o WHERE o.status = 'active' AND ${outletScope(tx, ctx)} ORDER BY o.name`;
  return [
    ...w.map((x) => ({ key: locKey('warehouse', x.id), type: 'warehouse' as const, ...x })),
    ...o.map((x) => ({ key: locKey('outlet', x.id), type: 'outlet' as const, ...x })),
  ];
}

/** Every active location in the business (destinations for transfers). */
export async function allLocations(tx: Tx): Promise<Location[]> {
  const rows = await tx<{ type: LocType; id: string; name: string; code: string }[]>`
    SELECT 'warehouse' AS type, id, name, code FROM warehouses WHERE status = 'active'
    UNION ALL SELECT 'outlet', id, name, code FROM outlets WHERE status = 'active'
    ORDER BY type DESC, name`;
  return rows.map((r) => ({ key: locKey(r.type, r.id), ...r }));
}

export function requireLocation(locs: Location[], key: string | undefined, what = 'location'): Location {
  const l = locs.find((x) => x.key === key);
  if (!l) throw new UserError(`Choose a valid ${what}. You can only use places you are assigned to.`);
  return l;
}

export type CatalogItem = {
  id: string; name: string; sku: string; type: string; trackBatches: boolean; trackExpiry: boolean;
  stockUnit: string; defaultUnitId: string; defaultCost: number; gstRate: number;
  units: { id: string; name: string; code: string; factor: number }[];
};
/** Stockable products (everything except menu items made to order) with the units they can be entered in. */
export async function stockCatalog(tx: Tx): Promise<CatalogItem[]> {
  const rows = await tx<{
    id: string; name: string; sku: string; product_type: string; track_batches: boolean; track_expiry: boolean;
    stock_unit_id: string; purchase_unit_id: string; purchase_price: string; gst_rate: string; units: { id: string; name: string; code: string; factor: string }[];
  }[]>`
    SELECT p.id, p.name, p.sku, p.product_type, p.track_batches, p.track_expiry, p.stock_unit_id, p.purchase_unit_id, p.purchase_price, p.gst_rate,
           (SELECT json_agg(json_build_object('id', u.id, 'name', u.name, 'code', u.code, 'factor', x.factor) ORDER BY x.factor)
            FROM (SELECT p.stock_unit_id AS unit_id, 1::numeric AS factor
                  UNION SELECT pu.unit_id, pu.factor FROM product_units pu WHERE pu.product_id = p.id) x
            JOIN units u ON u.id = x.unit_id) AS units
    FROM products p WHERE p.status = 'active' AND p.product_type <> 'finished' ORDER BY p.name`;
  return rows.map((r) => {
    const units = r.units.map((u) => ({ ...u, factor: Number(u.factor) }));
    const pf = units.find((u) => u.id === r.purchase_unit_id)?.factor ?? 1;
    return {
      id: r.id, name: r.name, sku: r.sku, type: r.product_type, trackBatches: r.track_batches, trackExpiry: r.track_expiry,
      stockUnit: units.find((u) => u.id === r.stock_unit_id)?.code ?? '', defaultUnitId: r.purchase_unit_id,
      defaultCost: Number(r.purchase_price) / pf, gstRate: Number(r.gst_rate), units,
    };
  });
}

/** Catalog for a stock screen: outlet-only staff without products.manage never get head-office purchase prices. */
export async function screenCatalog(tx: Tx, ctx: TenantContext): Promise<CatalogItem[]> {
  const cat = await stockCatalog(tx);
  return isOutletOnly(ctx) && !can(ctx.permissions, 'products.manage') ? cat.map((c) => ({ ...c, defaultCost: 0 })) : cat;
}

type Posted = { batch_id: string | null; qty: string; unit_cost: string; balance_after: string };

/**
 * Creates a movement (idempotent on `key`) and runs `fn` to post its lines. Returns null if this key was
 * already posted (a double tap or a retry after a lost response), so the caller can show the existing entry.
 */
export async function createMovement(tx: Tx, ctx: TenantContext, m: {
  key: string; type: string; from?: { type: LocType; id: string }; to?: { type: LocType; id: string };
  reason?: string; reference?: string; notes?: string; reverses?: string; number?: string;
}): Promise<{ id: string; number: string; duplicate: boolean }> {
  const [dup] = await tx<{ id: string; number: string }[]>`SELECT id, number FROM stock_movements WHERE idempotency_key = ${m.key} AND created_by = ${ctx.userId}`;
  if (dup) return { ...dup, duplicate: true };
  const n = m.number ?? (await tx<{ n: string }[]>`SELECT next_number(${'mv_' + m.type}, ${MOVEMENT_PREFIX[m.type]}, 5) AS n`)[0].n;
  const [row] = await tx<{ id: string; number: string }[]>`
    INSERT INTO stock_movements (tenant_id, number, movement_type, from_type, from_id, to_type, to_id, reason, reference, notes,
                                 idempotency_key, reverses_movement_id, created_by)
    VALUES (${ctx.tenantId}, ${n}, ${m.type}, ${m.from?.type ?? null}, ${m.from?.id ?? null}, ${m.to?.type ?? null}, ${m.to?.id ?? null},
            ${m.reason ?? null}, ${m.reference ?? null}, ${m.notes ?? ''}, ${m.key}, ${m.reverses ?? null}, ${ctx.userId})
    RETURNING id, number`;
  return { ...row, duplicate: false };
}

/** Posts one line; turns database refusals into plain messages naming the product and place. */
export async function post(tx: Tx, a: {
  movementId: string; productId: string; productName: string; stockUnit: string; loc: { type: LocType; id: string; name?: string };
  qty: number; unitCost?: number | null; batchId?: string | null; enteredQty?: number; enteredUnitId?: string;
}): Promise<Posted[]> {
  try {
    // A savepoint keeps the outer transaction usable so we can read the available quantity for the message.
    return await tx.savepoint((sp) => sp<Posted[]>`
      SELECT * FROM stock_post(${a.movementId}, ${a.productId}, ${a.loc.type}, ${a.loc.id}, ${a.qty}::numeric,
                               ${a.unitCost ?? null}::numeric, ${a.batchId ?? null}::uuid, ${a.enteredQty ?? null}::numeric, ${a.enteredUnitId ?? null}::uuid)`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : '';
    const where = a.loc.name ? ` at ${a.loc.name}` : '';
    if (msg.includes('INSUFFICIENT_STOCK') || msg.includes('INSUFFICIENT_BATCH_STOCK')) {
      const [b] = await tx<{ qty: string }[]>`SELECT qty FROM stock_balances WHERE product_id = ${a.productId} AND location_type = ${a.loc.type} AND location_id = ${a.loc.id}`;
      throw new UserError(`Not enough ${a.productName}${where}. Available: ${fmtQty(b?.qty ?? 0)} ${a.stockUnit}. Nothing was saved.`);
    }
    if (msg.includes('BATCH_REQUIRED')) throw new UserError(`${a.productName} needs a batch number. Nothing was saved.`);
    throw e;
  }
}

/** Finds or creates a batch for a product. */
export async function batchFor(tx: Tx, ctx: TenantContext, productId: string, batchNo: string, expiry?: string | null, mfg?: string | null) {
  // Batches are write-once: an existing batch keeps its first expiry date.
  await tx`
    INSERT INTO stock_batches (tenant_id, product_id, batch_no, expiry_date, mfg_date)
    VALUES (${ctx.tenantId}, ${productId}, ${batchNo}, ${expiry ?? null}, ${mfg ?? null})
    ON CONFLICT (tenant_id, product_id, batch_no) DO NOTHING`;
  const [b] = await tx<{ id: string }[]>`SELECT id FROM stock_batches WHERE product_id = ${productId} AND batch_no = ${batchNo}`;
  return b.id;
}

/** SQL condition: a balance/ledger row (alias) belongs to one of these locations. */
export function inLocations(tx: Tx, locs: Location[], alias = 'b') {
  const w = locs.filter((l) => l.type === 'warehouse').map((l) => l.id);
  const o = locs.filter((l) => l.type === 'outlet').map((l) => l.id);
  return tx`((${tx(alias + '.location_type')} = 'warehouse' AND ${tx(alias + '.location_id')} = ANY(${w}::uuid[]))
          OR (${tx(alias + '.location_type')} = 'outlet' AND ${tx(alias + '.location_id')} = ANY(${o}::uuid[])))`;
}

/** locKey → productId → quantity, for the stock forms' availability hints. */
export async function balanceMap(tx: Tx, locs: Location[]) {
  const rows = await tx<{ location_type: LocType; location_id: string; product_id: string; qty: string }[]>`
    SELECT b.location_type, b.location_id, b.product_id, b.qty FROM stock_balances b WHERE b.qty > 0 AND ${inLocations(tx, locs)}`;
  const map: Record<string, Record<string, number>> = {};
  for (const r of rows) (map[locKey(r.location_type, r.location_id)] ??= {})[r.product_id] = Number(r.qty);
  return map;
}
