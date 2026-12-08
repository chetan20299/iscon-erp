// Which outlets / warehouses a person may see inside their business.
//   Franchise owner : outlets they own + any listed in their membership
//   Others          : outlets listed in their membership; none listed = all
import type { Tx } from './db';
import type { TenantContext } from './session';

export function outletScope(tx: Tx, ctx: TenantContext, alias = 'o') {
  const col = (c: string) => tx(`${alias}.${c}`);
  if (ctx.role.code === 'franchise_owner') {
    return tx`(${col('franchise_owner_id')} = ${ctx.userId} OR ${col('id')} = ANY(${ctx.scope.outletIds}::uuid[]))`;
  }
  if (ctx.scope.outletIds.length) return tx`${col('id')} = ANY(${ctx.scope.outletIds}::uuid[])`;
  return tx`TRUE`;
}

export const OUTLET_ROLE_CODES = ['franchise_owner', 'outlet_manager', 'cart_operator'];
/** Franchise / outlet staff (roles.outlet_only, migration 0016). Never see or act on warehouses. */
export const isOutletOnly = (ctx: TenantContext) => ctx.role.outletOnly ?? OUTLET_ROLE_CODES.includes(ctx.role.code ?? '');

export function warehouseScope(tx: Tx, ctx: TenantContext, alias = 'w') {
  const col = (c: string) => tx(`${alias}.${c}`);
  // Checked first: "no warehouses listed = all" must never reach an outlet-only role (audit M4).
  if (isOutletOnly(ctx)) return tx`FALSE`;
  if (ctx.scope.warehouseIds.length) {
    return tx`(${col('id')} = ANY(${ctx.scope.warehouseIds}::uuid[]) OR ${col('manager_user_id')} = ${ctx.userId})`;
  }
  return tx`TRUE`;
}

/** Is this outlet inside the user's scope? */
export async function outletVisible(tx: Tx, ctx: TenantContext, outletId: string) {
  const [r] = await tx`SELECT 1 FROM outlets o WHERE o.id = ${outletId} AND ${outletScope(tx, ctx)}`;
  return !!r;
}

/** Is this warehouse inside the user's scope? */
export async function warehouseVisible(tx: Tx, ctx: TenantContext, warehouseId: string) {
  const [r] = await tx`SELECT 1 FROM warehouses w WHERE w.id = ${warehouseId} AND ${warehouseScope(tx, ctx)}`;
  return !!r;
}
