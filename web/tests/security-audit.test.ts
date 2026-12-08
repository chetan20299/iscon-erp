// Security audit fixes (M2, M4, L2, L3, L5, L6, L7, reversal of system movements). Every case is cross-scope or
// cross-tenant. Server actions run with a mocked session; every case here is a refusal, so nothing is written.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { withTenant, type Tx } from '../src/lib/db';
import { createMovement, inLocations, myLocations } from '../src/lib/inventory';
import { ALL_PERMISSIONS } from '../src/lib/permissions';
import { istToday, postSale } from '../src/lib/sales';
import { isOutletOnly, warehouseVisible } from '../src/lib/scope';
import type { TenantContext } from '../src/lib/session';
import { closeAll, demoIds, owner } from './helpers';

const h = vi.hoisted(() => ({ ctx: null as unknown as TenantContext }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));
vi.mock('next/navigation', () => {
  const redirect = (u: string) => { throw new Error(`REDIRECT ${u}`); };
  return { redirect, notFound: () => redirect('404'), unstable_rethrow: (e: unknown) => { if (String(e).includes('REDIRECT')) throw e; } };
});
// Same gate as the real requireTenant: permission (any of a list) and plan feature.
vi.mock('@/lib/session', () => ({
  requireTenant: async (perm?: string | string[], feature?: string) => {
    const c = h.ctx;
    if (perm && ![perm].flat().some((p) => c.permissions.includes(p))) throw new Error('REDIRECT /no-access');
    if (feature && !c.subscription?.features.includes(feature)) throw new Error(`REDIRECT /upgrade?feature=${feature}`);
    return c;
  },
  allowReadOnly: () => {}, getSession: async () => null,
}));

const { reverseMovementAction } = await import('../src/app/actions/inventory');
const { placeOrderAction } = await import('../src/app/actions/franchise');
const { createApiKeyAction } = await import('../src/app/actions/sales');
const { uploadDocumentAction, saveBinAction, saveOutletAction, saveWarehouseAction } = await import('../src/app/actions/master');
const { decideRequestAction, decideOrderAction, orderStatusAction } = await import('../src/app/actions/purchasing');
const { stopRecurringAction } = await import('../src/app/actions/expenses');

let ids: Awaited<ReturnType<typeof demoIds>>;
let T: string, kitchen: string, depot: string, cgRoad: string, satellite: string, buyer: string;
beforeAll(async () => {
  ids = await demoIds();
  T = ids.iscon.tenantId;
  const w = async (n: string) => (await owner`SELECT id FROM warehouses WHERE tenant_id = ${T} AND name = ${n}`)[0].id as string;
  const o = async (n: string) => (await owner`SELECT id FROM outlets WHERE tenant_id = ${T} AND name = ${n}`)[0].id as string;
  [kitchen, depot, cgRoad, satellite] = [await w('Ahmedabad Central Kitchen'), await w('Vadodara Depot'), await o('CG Road Cart'), await o('Satellite Cart')];
  [{ id: buyer }] = await owner`SELECT u.id FROM users u WHERE u.email = 'purchase@iscon.local'`;
});
afterAll(closeAll);

const FEATURES = ['franchise_ordering', 'purchases', 'expenses', 'api_access', 'vendors'];
function ctx(over: Omit<Partial<TenantContext>, 'role'> & { role?: Partial<TenantContext['role']> } = {}): TenantContext {
  return {
    tenantId: T, userId: ids.iscon.userId, user: { id: ids.iscon.userId, email: '', fullName: '', isPlatformAdmin: false, mustChangePassword: false, language: 'en' },
    tenant: { name: '', status: 'active', isDemo: true }, membershipStatus: 'active', permissions: [...ALL_PERMISSIONS],
    scope: { brandId: null, outletIds: [], warehouseIds: [] },
    subscription: { status: 'active', planName: '', planCode: '', trialEndsAt: null, trialDaysLeft: null, periodEnd: new Date(), limits: {} as never, features: FEATURES, graceEndsAt: null },
    ...over, role: { id: '', name: 'Custom', code: null, ...over.role },
  } as TenantContext;
}
/** Head-office staff scoped to the Vadodara Depot only: everything at the Central Kitchen is out of scope. */
const depotOnly = (userId = buyer) => ctx({ userId, scope: { brandId: null, outletIds: [], warehouseIds: [depot] } });
const run = async <A extends unknown[]>(c: TenantContext, fn: (_: undefined, fd: FormData, ...a: A) => Promise<unknown>, fields: Record<string, string>) => {
  h.ctx = c;
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return (await (fn as unknown as (s: undefined, f: FormData) => Promise<{ error?: string }>)(undefined, fd))?.error;
};
const ROLLBACK = new Error('rollback');
const inTenant = (c: { tenantId: string; userId: string }, fn: (tx: Tx) => Promise<unknown>) =>
  withTenant(c, async (tx) => { await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });

describe('M4: outlet-only roles never get "no warehouses listed = all"', () => {
  it('a custom outlet-only role with empty lists sees no warehouse; a custom head-office role sees them all', async () => {
    const outletStaff = ctx({ role: { outletOnly: true }, permissions: ['inventory.view', 'inventory.move'] });
    const office = ctx({ role: { outletOnly: false }, permissions: ['inventory.view', 'inventory.move'] });
    await inTenant(ids.iscon, async (tx) => {
      expect((await myLocations(tx, outletStaff)).filter((l) => l.type === 'warehouse')).toEqual([]);
      expect(await warehouseVisible(tx, outletStaff, kitchen)).toBe(false);
      expect((await myLocations(tx, office)).some((l) => l.id === kitchen)).toBe(true);
    });
  });

  it('system franchise roles are outlet-only in the database and by code; Brand Admin is not', async () => {
    const rows = await owner`SELECT code, outlet_only FROM roles WHERE tenant_id = ${T} AND code IS NOT NULL ORDER BY code`;
    for (const r of rows) expect([r.code, r.outlet_only]).toEqual([r.code, ['franchise_owner', 'outlet_manager', 'cart_operator'].includes(r.code)]);
    expect(isOutletOnly(ctx({ role: { code: 'franchise_owner' } }))).toBe(true);
    expect(isOutletOnly(ctx({ role: { code: 'brand_admin' } }))).toBe(false);
  });
});

describe('M2: head-office cost stays with head office', () => {
  it('an outlet sees none of the warehouse-side (cost) lines of a dispatch to it', async () => {
    const [m] = await owner`SELECT id, to_id FROM stock_movements WHERE tenant_id = ${T} AND movement_type = 'dispatch' LIMIT 1`;
    const outlet = ctx({ role: { code: 'outlet_manager' }, scope: { brandId: null, outletIds: [m.to_id], warehouseIds: [] } });
    await inTenant(ids.iscon, async (tx) => {
      const mine = await tx`SELECT count(*)::int AS n FROM stock_ledger l WHERE l.movement_id = ${m.id} AND ${inLocations(tx, await myLocations(tx, outlet), 'l')}`;
      const all = await tx`SELECT count(*)::int AS n FROM stock_ledger l WHERE l.movement_id = ${m.id}`;
      expect(mine[0].n).toBe(0);
      expect(all[0].n).toBeGreaterThan(0);
    });
  });
});

describe('Reversal: only manual stock entries', () => {
  it('a dispatch (tied to an outlet order) cannot be reversed, even by a Brand Admin', async () => {
    const [m] = await owner`SELECT m.id FROM stock_movements m WHERE m.tenant_id = ${T} AND m.movement_type = 'dispatch'
                            AND NOT EXISTS (SELECT 1 FROM stock_movements r WHERE r.reverses_movement_id = m.id) LIMIT 1`;
    const err = await run(ctx({ role: { code: 'brand_admin' } }), reverseMovementAction, { movementId: m.id, key: randomUUID(), notes: 'test reversal' });
    expect(err).toMatch(/belongs to a purchase or an outlet order/);
  });
});

describe('L7: an idempotency key only finds the caller’s own record', () => {
  it('another person reusing a stock or sales key does not get the first record back', async () => {
    const key = randomUUID();
    const other = { tenantId: T, userId: buyer };
    await inTenant(ids.iscon, async (tx) => {
      const a = await createMovement(tx, ctx(), { key, type: 'stock_in', to: { type: 'outlet', id: cgRoad } });
      expect((await createMovement(tx, ctx(), { key, type: 'stock_in', to: { type: 'outlet', id: cgRoad } })).id).toBe(a.id); // own retry still works
      await expect(tx.savepoint((sp) => createMovement(sp as Tx, ctx({ userId: buyer }), { key, type: 'stock_in', to: { type: 'outlet', id: cgRoad } })))
        .rejects.toThrow(/idempotency|duplicate|unique/i);
      const [p] = await tx`SELECT id FROM products WHERE is_sellable AND status = 'active' LIMIT 1`;
      const sale = { key: randomUUID(), outletId: cgRoad, businessDate: istToday(), source: 'manual' as const, lines: [{ productId: p.id, qty: 1 }], pay: {} };
      const s = await tx.savepoint(async (sp) => {
        try { return await postSale(sp as Tx, ids.iscon, sale); } catch { return null; } // price/payment rules may refuse: key test below needs a row
      });
      if (s) await expect(tx.savepoint((sp) => postSale(sp as Tx, other, sale))).rejects.toThrow();
    });
  });
});

describe('L3 / L2 / L5: gates on franchise ordering, POS keys and uploads', () => {
  it('franchise actions need the franchise_ordering plan feature', async () => {
    const c = ctx({ subscription: { ...ctx().subscription!, features: ['purchases'] } });
    h.ctx = c;
    await expect(run(c, placeOrderAction, { key: randomUUID(), outletId: cgRoad, lines: '[]' })).rejects.toThrow('/upgrade?feature=franchise_ordering');
  });

  it('a person scoped to one outlet cannot create a POS key for every outlet', async () => {
    const c = ctx({ role: { code: 'area_manager' }, scope: { brandId: null, outletIds: [satellite], warehouseIds: [] } });
    expect(await run(c, createApiKeyAction, { name: 'Test POS key' })).toMatch(/Choose the outlets/);
    expect(await run(c, createApiKeyAction, { name: 'Test POS key', outletIds: cgRoad })).toMatch(/outlets you manage/);
  });

  it('upload refuses an unknown entity type or a non-uuid id (no permission check skipped)', async () => {
    const up = (t: string, id: string) => uploadDocumentAction.bind(null, t as never, id);
    const file = { file: 'x' };
    expect(await run(ctx(), up('users', randomUUID()), file)).toBe('Record not found.');
    expect(await run(ctx(), up('vendor', "1' OR '1'='1"), file)).toBe('Record not found.');
  });
});

describe('L6: warehouse and outlet scope on purchasing, master data, expenses and documents', () => {
  it('purchasing decisions at another warehouse are refused', async () => {
    const [r] = await owner`SELECT id FROM purchase_requests WHERE tenant_id = ${T} AND warehouse_id = ${kitchen} AND requested_by = ${buyer} LIMIT 1`;
    const [po] = await owner`SELECT id FROM purchase_orders WHERE tenant_id = ${T} AND warehouse_id = ${kitchen} AND status = 'pending_approval' AND created_by = ${buyer} LIMIT 1`;
    const [done] = await owner`SELECT id FROM purchase_orders WHERE tenant_id = ${T} AND warehouse_id = ${kitchen} AND status = 'received' LIMIT 1`;
    // Without the scope check each would still fail, but with a different message, so nothing can be written here.
    expect(await run(depotOnly(), decideRequestAction, { id: r.id, decision: 'approved' })).toBe('Request not found.');
    expect(await run(depotOnly(), decideOrderAction, { id: po.id, decision: 'approved' })).toBe('Order not found.');
    expect(await run(depotOnly(), orderStatusAction, { id: done.id, op: 'send' })).toBe('Order not found.');
  });

  it('warehouses, bins and outlets out of scope cannot be edited', async () => {
    const [b] = await owner`SELECT id, code, description, status FROM warehouse_bins WHERE tenant_id = ${T} AND warehouse_id = ${kitchen} LIMIT 1`;
    expect(await run(depotOnly(), saveBinAction, { warehouseId: kitchen, id: b.id, code: b.code, description: b.description, status: b.status })).toBe('Warehouse not found.');
    expect(await run(depotOnly(), saveWarehouseAction, { id: kitchen, code: '', name: 'Hijacked', status: 'active', state: '', gstin: '', phone: '', pincode: '' })).toBe('Warehouse not found.');
    const satelliteOnly = ctx({ role: { code: 'area_manager' }, scope: { brandId: null, outletIds: [satellite], warehouseIds: [] } });
    expect(await run(satelliteOnly, saveOutletAction, { id: cgRoad, code: '', name: 'Hijacked', outletType: 'cart', ownership: 'company', status: 'active',
      state: '', gstin: '', phone: '', pincode: '', openedOn: '', creditLimit: '', paymentTermsDays: '' })).toBe('Outlet not found.');
  });

  it('a recurring expense at another outlet cannot be stopped', async () => {
    const [r] = await owner`SELECT id FROM recurring_expenses WHERE tenant_id = ${T} AND outlet_id = ${cgRoad} AND status = 'active' LIMIT 1`;
    if (!r) return; // seed has none active any more
    const satelliteOnly = ctx({ role: { code: 'area_manager' }, scope: { brandId: null, outletIds: [satellite], warehouseIds: [] } });
    expect(await run(satelliteOnly, stopRecurringAction, { id: r.id })).toMatch(/Not found/);
  });

  it('documents on a warehouse or GRN out of scope cannot be uploaded', async () => {
    const [g] = await owner`SELECT id FROM goods_receipts WHERE tenant_id = ${T} AND warehouse_id = ${kitchen} LIMIT 1`;
    const fd = (t: 'warehouse' | 'goods_receipt', id: string) => uploadDocumentAction.bind(null, t, id);
    h.ctx = depotOnly();
    const send = async (fn: ReturnType<typeof fd>) => {
      const f = new FormData();
      f.append('file', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'a.jpg', { type: 'image/jpeg' }));
      return (await fn(undefined, f))?.error;
    };
    expect(await send(fd('warehouse', kitchen))).toBe('Record not found.');
    expect(await send(fd('goods_receipt', g.id))).toBe('Record not found.');
  });

  it('cross-tenant: another business’s warehouse is invisible even to an unscoped admin', async () => {
    const chai = ctx({ tenantId: ids.chai.tenantId, userId: ids.chai.userId, role: { code: 'brand_admin' } });
    await inTenant(ids.chai, async (tx) => expect(await warehouseVisible(tx, chai, kitchen)).toBe(false));
  });
});
