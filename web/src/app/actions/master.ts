'use server';
// Phase 2 master data: brands, categories, units, products, vendors, vendor products,
// warehouses, bins, outlets, staff location scope and document uploads.
// Records are never deleted: status = inactive / closed / blocked instead.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { withTenant, type Tx } from '@/lib/db';
import { saveDocument, type EntityType } from '@/lib/documents';
import { UserError, isUniqueViolation } from '@/lib/errors';
import { optional, parseForm, req, runAction, type FormState } from '@/lib/forms';
import { GST_RATES, PATTERNS, STATES, isValidGstin } from '@/lib/india';
import type { Permission } from '@/lib/permissions';
import { hasFeature, withinLimit, type LimitKey } from '@/lib/plans';
import { outletVisible, warehouseVisible } from '@/lib/scope';
import { requireTenant, type TenantContext } from '@/lib/session';
import { autoFactor, type Unit } from '@/lib/units';

// ---------- field rules ----------
const optPattern = (re: RegExp, msg: string, upper = false) => z.string().optional().transform((v) => (v ?? '').trim())
  .transform((v) => (upper ? v.toUpperCase() : v).replace(/\s+/g, ''))
  .refine((v) => v === '' || re.test(v), msg).transform((v) => v || undefined);
const gstin = z.string().optional().transform((v) => (v ?? '').trim()).transform((v) => v.toUpperCase().replace(/\s+/g, ''))
  .refine((v) => v === '' || isValidGstin(v), 'GSTIN looks wrong. Please check all 15 characters.').transform((v) => v || undefined);
const mobile = optPattern(PATTERNS.mobile, 'Enter a valid mobile number (10 digits).');
const pincode = optPattern(PATTERNS.pincode, 'PIN code must be 6 digits.');
const state = z.string().trim().refine((v) => v === '' || (STATES as readonly string[]).includes(v), 'Choose a state from the list.').transform((v) => v || undefined);
function toNum(label: string, v: string, ctx: z.RefinementCtx, min: number, int: boolean): number {
  const n = Number(v);
  if (v === '' || !Number.isFinite(n) || n < min || (int && !Number.isInteger(n))) {
    ctx.addIssue({ code: 'custom', message: v === '' ? `${label} is required.` : `${label} must be ${int ? 'a whole number' : 'a number'}${min === 0 ? ' (0 or more)' : ''}.` });
    return z.NEVER;
  }
  return n;
}
const num = (label: string, { min = 0, int = false } = {}) =>
  z.string().trim().transform((v, ctx): number => toNum(label, v, ctx, min, int));
const optNum = (label: string, { min = 0, int = false } = {}) =>
  // A field hidden by a condition is absent from the form data: treat it like an empty one.
  z.string().trim().optional().transform((v, ctx): number | undefined => (!v ? undefined : toNum(label, v, ctx, min, int)));
const checkbox = z.preprocess((v) => v === 'on', z.boolean());
const optId = z.string().optional().transform((v) => v || undefined).pipe(z.uuid('Please choose an option.').optional());
const reqId = (msg = 'Please choose an option.') => z.uuid(msg);
const status = <T extends string>(...values: [T, ...T[]]) => z.enum(values).default(values[0]);
const code = (label: string) => z.string().trim().toUpperCase()
  .refine((v) => v === '' || /^[A-Z0-9][A-Z0-9-]{1,19}$/.test(v), `${label}: 2–20 letters, numbers or -.`).transform((v) => v || undefined);

// ---------- shared helpers ----------
const LIMIT_TABLE: Partial<Record<LimitKey, string>> = { max_outlets: 'outlets', max_warehouses: 'warehouses', max_brands: 'brands' };
const LIMIT_NAME: Partial<Record<LimitKey, string>> = { max_outlets: 'outlets', max_warehouses: 'warehouses', max_brands: 'brands' };

/** Plan limit check before creating or re-activating a location. */
async function assertLimit(tx: Tx, ctx: TenantContext, key: LimitKey) {
  const [{ n }] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM ${tx(LIMIT_TABLE[key]!)} WHERE status = 'active'`;
  if (!withinLimit(ctx.subscription?.limits ?? {}, key, n)) {
    throw new UserError(`Your plan allows ${ctx.subscription?.limits[key]} active ${LIMIT_NAME[key]}. Upgrade on the Plan & Billing page or deactivate one first.`);
  }
}

async function brandIdOrOnly(tx: Tx, brandId: string | undefined) {
  if (brandId) return brandId;
  const brands = await tx<{ id: string }[]>`SELECT id FROM brands WHERE status = 'active'`;
  if (brands.length !== 1) throw new UserError('Please choose a brand.');
  return brands[0].id;
}

function friendlyUnique(e: unknown): never {
  const c = String((e as { constraint_name?: string }).constraint_name ?? '');
  if (c.includes('sku')) throw new UserError('Another product already uses this SKU.');
  if (c.includes('barcode')) throw new UserError('Another product already uses this barcode.');
  if (c.includes('gstin')) throw new UserError('Another vendor already has this GSTIN.');
  if (c.includes('code')) throw new UserError('This code is already used. Choose another.');
  if (c.includes('name')) throw new UserError('This name is already used.');
  if (c.includes('preferred')) throw new UserError('Another vendor is already preferred for this product.');
  if (c.includes('vendor_products')) throw new UserError('This vendor already supplies this product in that unit. Edit the existing price instead.');
  throw new UserError('This record already exists.');
}

/** Runs a write; maps duplicate-key errors to friendly messages. */
async function write<T>(ctx: TenantContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  try { return await withTenant(ctx, fn); } catch (e) {
    if (isUniqueViolation(e)) friendlyUnique(e);
    if (e instanceof Error && e.message.includes('STOCK_UNIT_LOCKED')) throw new UserError('The stock unit cannot change after stock has moved. Every past entry is in that unit.');
    throw e;
  }
}

const idField = z.string().optional().transform((v) => v || undefined).pipe(z.uuid().optional());

// ---------- brands ----------
const brandSchema = z.object({
  id: idField, name: req('Brand name'), code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,12}$/, 'Code: 2–12 letters or numbers.'),
  industry: z.enum(['food_cart', 'qsr', 'restaurant', 'retail', 'services', 'other']),
  status: status('active', 'inactive'),
});
export async function saveBrandAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('settings.manage');
    const p = parseForm(brandSchema, fd); if (!p.ok) return p.state;
    const d = p.data;
    await write(ctx, async (tx) => {
      if (!d.id || d.status === 'active') {
        const [cur] = d.id ? await tx`SELECT status FROM brands WHERE id = ${d.id}` : [];
        if (!d.id || cur?.status !== 'active') {
          const [{ n }] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM brands WHERE status = 'active'`;
          if (n >= 1 && !hasFeature(ctx.subscription?.features, 'multi_brand')) throw new UserError('More than one brand needs the Enterprise plan.');
          await assertLimit(tx, ctx, 'max_brands');
        }
      }
      if (d.id) await tx`UPDATE brands SET name = ${d.name}, code = ${d.code}, industry = ${d.industry}, status = ${d.status} WHERE id = ${d.id}`;
      else await tx`INSERT INTO brands (tenant_id, name, code, industry) VALUES (${ctx.tenantId}, ${d.name}, ${d.code}, ${d.industry})`;
    });
    revalidatePath('/brands');
    return { ok: 'Brand saved.' };
  });
}

// ---------- categories ----------
const categorySchema = z.object({ id: idField, brandId: optId, name: req('Category name', 60), status: status('active', 'inactive') });
export async function saveCategoryAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('products.manage');
    const p = parseForm(categorySchema, fd); if (!p.ok) return p.state;
    const d = p.data;
    await write(ctx, async (tx) => {
      if (d.id) await tx`UPDATE product_categories SET name = ${d.name}, status = ${d.status} WHERE id = ${d.id}`;
      else await tx`INSERT INTO product_categories (tenant_id, brand_id, name) VALUES (${ctx.tenantId}, ${await brandIdOrOnly(tx, d.brandId)}, ${d.name})`;
    });
    revalidatePath('/products/categories');
    return { ok: `Category “${d.name}” saved.` };
  });
}

// ---------- units ----------
const unitSchema = z.object({
  code: z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9_]{0,15}$/, 'Short code: lowercase letters, e.g. "jar".'),
  name: req('Unit name', 40),
  dimension: z.enum(['mass', 'volume', 'count', 'pack']),
  factorToBase: optNum('Size', { min: 0.00000001 }),
});
export async function saveUnitAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('products.manage');
    const p = parseForm(unitSchema, fd); if (!p.ok) return p.state;
    const d = p.data;
    if (d.dimension !== 'pack' && !d.factorToBase) return { fieldErrors: { factorToBase: ['Enter how many grams / ml / pieces are in one unit.'] }, values: Object.fromEntries([...fd].map(([k, v]) => [k, String(v)])) };
    await write(ctx, (tx) => tx`
      INSERT INTO units (tenant_id, code, name, dimension, factor_to_base)
      VALUES (${ctx.tenantId}, ${d.code}, ${d.name}, ${d.dimension}, ${d.dimension === 'pack' ? 1 : d.factorToBase!})`);
    revalidatePath('/products/units');
    return { ok: `Unit “${d.name}” added.` };
  });
}

// ---------- products ----------
const PRODUCT_TYPES = ['raw_material', 'semi_finished', 'finished', 'packaging', 'consumable', 'cleaning', 'equipment', 'other'] as const;
const SKU_PREFIX: Record<(typeof PRODUCT_TYPES)[number], string> = {
  raw_material: 'RM-', semi_finished: 'SF-', finished: 'FG-', packaging: 'PK-', consumable: 'CN-', cleaning: 'CL-', equipment: 'EQ-', other: 'OT-',
};
const productSchema = z.object({
  id: idField,
  brandId: optId,
  name: req('Product name'),
  sku: z.string().trim().toUpperCase().refine((v) => v === '' || /^[A-Z0-9][A-Z0-9_.-]{1,39}$/.test(v), 'SKU: letters, numbers, - . _ only.').transform((v) => v || undefined),
  barcode: z.string().trim().refine((v) => v === '' || /^[A-Za-z0-9-]{4,48}$/.test(v), 'Barcode: 4–48 letters or numbers.').transform((v) => v || undefined),
  productType: z.enum(PRODUCT_TYPES, 'Choose the product type.'),
  categoryId: optId,
  description: optional(1000),
  stockUnitId: reqId('Choose the stock unit.'),
  purchaseUnitId: reqId('Choose the purchase unit.'),
  consumptionUnitId: reqId('Choose the usage unit.'),
  purchaseFactor: optNum('Conversion', { min: 0.00000001 }),
  consumptionFactor: optNum('Conversion', { min: 0.00000001 }),
  purchasePrice: num('Purchase price'),
  sellingPrice: optNum('Selling price'),
  franchisePrice: optNum('Franchise price'),
  isSellable: checkbox,
  isOrderable: checkbox,
  minStock: num('Minimum stock'),
  maxStock: optNum('Maximum stock'),
  reorderLevel: num('Reorder level'),
  reorderQty: optNum('Reorder quantity', { min: 0.0001 }),
  gstRate: z.enum(GST_RATES, 'Choose a GST rate.'),
  hsnCode: optPattern(PATTERNS.hsn, 'HSN code is 4 to 8 digits.'),
  trackBatches: checkbox,
  trackExpiry: checkbox,
  shelfLifeDays: optNum('Shelf life', { min: 1, int: true }),
  status: status('active', 'inactive'),
});

export async function saveProductAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('products.manage');
    const p = parseForm(productSchema, fd); if (!p.ok) return p.state;
    const d = p.data;
    const errors: Record<string, string[]> = {};
    if (d.maxStock !== undefined && d.maxStock < d.minStock) errors.maxStock = ['Maximum cannot be less than minimum.'];
    if (d.isSellable && d.sellingPrice === undefined) errors.sellingPrice = ['Enter the selling price for a product sold at outlets.'];

    const id = await write(ctx, async (tx) => {
      const units = await tx<Unit[]>`SELECT id, code, name, dimension, factor_to_base FROM units`;
      const u = (uid: string) => units.find((x) => x.id === uid);
      const stock = u(d.stockUnitId);
      if (!stock) throw new UserError('Choose a valid stock unit.');
      const factors: [string, number][] = [];
      for (const [field, unitId, given] of [['purchaseFactor', d.purchaseUnitId, d.purchaseFactor], ['consumptionFactor', d.consumptionUnitId, d.consumptionFactor]] as const) {
        const unit = u(unitId);
        if (!unit) { errors[field] = ['Choose a valid unit.']; continue; }
        if (unit.id === stock.id) continue;
        const f = autoFactor(unit, stock) ?? given;
        if (!f) errors[field] = [`How many ${stock.name} are in one ${unit.name}?`];
        else factors.push([unit.id, f]);
      }
      if (Object.keys(errors).length) return null;

      const brandId = await brandIdOrOnly(tx, d.brandId);
      const sku = d.sku ?? (await tx<{ n: string }[]>`SELECT next_number(${'sku_' + d.productType}, ${SKU_PREFIX[d.productType]}) AS n`)[0].n;
      const row = {
        brand_id: brandId, sku, barcode: d.barcode ?? null, name: d.name, description: d.description ?? '', product_type: d.productType,
        category_id: d.categoryId ?? null, stock_unit_id: d.stockUnitId, purchase_unit_id: d.purchaseUnitId,
        consumption_unit_id: d.consumptionUnitId, purchase_price: d.purchasePrice, selling_price: d.sellingPrice ?? null,
        min_stock: d.minStock, max_stock: d.maxStock ?? null, reorder_level: d.reorderLevel, reorder_qty: d.reorderQty ?? null,
        gst_rate: Number(d.gstRate), hsn_code: d.hsnCode ?? null, track_batches: d.trackBatches || d.trackExpiry,
        track_expiry: d.trackExpiry, shelf_life_days: d.shelfLifeDays ?? null, is_sellable: d.isSellable,
        is_orderable: d.isOrderable, franchise_price: d.isOrderable ? d.franchisePrice ?? null : null, status: d.status,
      };
      let productId: string;
      if (d.id) {
        await tx`UPDATE products SET ${tx(row)} WHERE id = ${d.id}`;
        productId = d.id;
      } else {
        [{ id: productId }] = await tx<{ id: string }[]>`INSERT INTO products ${tx({ ...row, tenant_id: ctx.tenantId, created_by: ctx.userId })} RETURNING id`;
      }
      for (const [unitId, factor] of factors) {
        await tx`INSERT INTO product_units (tenant_id, product_id, unit_id, factor) VALUES (${ctx.tenantId}, ${productId}, ${unitId}, ${factor})
                 ON CONFLICT (product_id, unit_id) DO UPDATE SET factor = EXCLUDED.factor`;
      }
      return productId;
    });
    if (!id) return { error: 'Please correct the highlighted fields.', fieldErrors: errors, values: Object.fromEntries([...fd].map(([k, v]) => [k, String(v)])) };
    revalidatePath('/products');
    redirect(`/products/${id}?saved=1`);
  });
}

// ---------- vendors ----------
const vendorSchema = z.object({
  id: idField,
  name: req('Vendor name'),
  businessName: optional(120),
  contactPerson: optional(80),
  mobile, whatsapp: mobile,
  email: z.string().trim().toLowerCase().refine((v) => v === '' || z.email().safeParse(v).success, 'Enter a valid email.').transform((v) => v || undefined),
  address: optional(300), state, city: optional(60), pincode, gstin,
  pan: optPattern(PATTERNS.pan, 'PAN looks wrong (e.g. ABCDE1234F).', true),
  bankName: optional(80),
  bankAccountNo: optPattern(PATTERNS.account, 'Account number: 6 to 20 digits.'),
  bankIfsc: optPattern(PATTERNS.ifsc, 'IFSC looks wrong (e.g. SBIN0001234).', true),
  upiId: optPattern(PATTERNS.upi, 'UPI ID looks wrong (e.g. name@okbank).'),
  category: optional(60),
  paymentTermsDays: num('Payment terms', { int: true }),
  creditLimit: optNum('Credit limit'),
  openingBalance: z.string().trim().transform((v, ctx) => {
    if (v === '') return 0;
    const n = Number(v);
    if (!Number.isFinite(n)) { ctx.addIssue({ code: 'custom', message: 'Opening balance must be a number.' }); return z.NEVER; }
    return n;
  }),
  openingBalanceDate: z.string().trim().refine((v) => v === '' || !Number.isNaN(Date.parse(v)), 'Enter a valid date.').transform((v) => v || undefined),
  status: status('active', 'inactive', 'blocked'),
  notes: optional(1000),
});

export async function saveVendorAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('vendors.manage', 'vendors');
    const p = parseForm(vendorSchema, fd); if (!p.ok) return p.state;
    const d = p.data;
    if (d.pan && d.gstin && d.gstin.slice(2, 12) !== d.pan) {
      return { error: 'PAN does not match the GSTIN.', fieldErrors: { pan: ['Characters 3–12 of a GSTIN are the PAN. They do not match.'] }, values: Object.fromEntries([...fd].map(([k, v]) => [k, String(v)])) };
    }
    const row = {
      name: d.name, business_name: d.businessName ?? null, contact_person: d.contactPerson ?? null, mobile: d.mobile ?? null,
      whatsapp: d.whatsapp ?? null, email: d.email ?? null, address: d.address ?? null, state: d.state ?? null, city: d.city ?? null,
      pincode: d.pincode ?? null, gstin: d.gstin ?? null, pan: d.pan ?? d.gstin?.slice(2, 12) ?? null, bank_name: d.bankName ?? null,
      bank_account_no: d.bankAccountNo ?? null, bank_ifsc: d.bankIfsc ?? null, upi_id: d.upiId ?? null, category: d.category ?? null,
      payment_terms_days: d.paymentTermsDays ?? 7, credit_limit: d.creditLimit ?? null, opening_balance: d.openingBalance,
      opening_balance_date: d.openingBalanceDate ?? null, status: d.status, notes: d.notes ?? '',
    };
    const id = await write(ctx, async (tx) => {
      if (d.id) { await tx`UPDATE vendors SET ${tx(row)} WHERE id = ${d.id}`; return d.id; }
      const [{ n }] = await tx<{ n: string }[]>`SELECT next_number('vendor', 'VEN-') AS n`;
      const [r] = await tx<{ id: string }[]>`INSERT INTO vendors ${tx({ ...row, tenant_id: ctx.tenantId, code: n, created_by: ctx.userId })} RETURNING id`;
      return r.id;
    });
    revalidatePath('/vendors');
    redirect(`/vendors/${id}?saved=1`);
  });
}

const vendorProductSchema = z.object({
  vendorId: reqId(), productId: reqId('Choose a product.'), unitId: reqId('Choose a unit.'),
  price: num('Price'), vendorSku: optional(40), minOrderQty: optNum('Minimum order', { min: 0.0001 }),
  leadTimeDays: optNum('Delivery days', { int: true }), isPreferred: checkbox, status: status('active', 'inactive'),
});

/** Adds or updates what a vendor supplies and at what price. Price changes are kept as history. */
export async function saveVendorProductAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('vendors.manage', 'vendors');
    const p = parseForm(vendorProductSchema, fd); if (!p.ok) return p.state;
    const d = p.data;
    await write(ctx, async (tx) => {
      const [prod] = await tx<{ stock_unit_id: string }[]>`SELECT stock_unit_id FROM products WHERE id = ${d.productId}`;
      if (!prod) throw new UserError('Product not found.');
      if (d.unitId !== prod.stock_unit_id) {
        const [known] = await tx`SELECT 1 FROM product_units WHERE product_id = ${d.productId} AND unit_id = ${d.unitId}`;
        if (!known) {
          const units = await tx<Unit[]>`SELECT id, code, name, dimension, factor_to_base FROM units WHERE id IN (${d.unitId}, ${prod.stock_unit_id})`;
          const unit = units.find((x) => x.id === d.unitId), stock = units.find((x) => x.id === prod.stock_unit_id);
          const f = unit && stock ? autoFactor(unit, stock) : null;
          if (!f) throw new UserError('This product has no conversion for that unit. Add it on the product page first (purchase unit), or choose another unit.');
          await tx`INSERT INTO product_units (tenant_id, product_id, unit_id, factor) VALUES (${ctx.tenantId}, ${d.productId}, ${d.unitId}, ${f})`;
        }
      }
      if (d.isPreferred) await tx`UPDATE vendor_products SET is_preferred = false WHERE product_id = ${d.productId} AND is_preferred AND vendor_id <> ${d.vendorId}`;
      await tx`
        INSERT INTO vendor_products (tenant_id, vendor_id, product_id, unit_id, price, vendor_sku, min_order_qty, lead_time_days, is_preferred, status)
        VALUES (${ctx.tenantId}, ${d.vendorId}, ${d.productId}, ${d.unitId}, ${d.price}, ${d.vendorSku ?? null}, ${d.minOrderQty ?? null},
                ${d.leadTimeDays ?? null}, ${d.isPreferred}, ${d.status})
        ON CONFLICT (tenant_id, vendor_id, product_id, unit_id) DO UPDATE SET
          price = EXCLUDED.price, vendor_sku = EXCLUDED.vendor_sku, min_order_qty = EXCLUDED.min_order_qty,
          lead_time_days = EXCLUDED.lead_time_days, is_preferred = EXCLUDED.is_preferred, status = EXCLUDED.status`;
    });
    revalidatePath(`/vendors/${d.vendorId}`);
    revalidatePath(`/products/${d.productId}`);
    return { ok: 'Saved. Price history updated.' };
  });
}

// ---------- warehouses & bins ----------
const warehouseSchema = z.object({
  id: idField, code: code('Code'), name: req('Warehouse name'), brandId: optId,
  address: optional(300), state, city: optional(60), pincode, gstin, phone: mobile, managerUserId: optId,
  status: status('active', 'inactive'),
});
export async function saveWarehouseAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('warehouses.manage');
    const p = parseForm(warehouseSchema, fd); if (!p.ok) return p.state;
    const d = p.data;
    const row = {
      name: d.name, brand_id: d.brandId ?? null, address: d.address ?? null, state: d.state ?? null, city: d.city ?? null,
      pincode: d.pincode ?? null, gstin: d.gstin ?? null, phone: d.phone ?? null, manager_user_id: d.managerUserId ?? null, status: d.status,
    };
    const id = await write(ctx, async (tx) => {
      if (d.id && !(await warehouseVisible(tx, ctx, d.id))) throw new UserError('Warehouse not found.');
      const [cur] = d.id ? await tx<{ status: string }[]>`SELECT status FROM warehouses WHERE id = ${d.id}` : [];
      if (d.status === 'active' && cur?.status !== 'active') await assertLimit(tx, ctx, 'max_warehouses');
      if (d.id) { await tx`UPDATE warehouses SET ${tx({ ...row, ...(d.code ? { code: d.code } : {}) })} WHERE id = ${d.id}`; return d.id; }
      const c = d.code ?? (await tx<{ n: string }[]>`SELECT next_number('warehouse', 'WH-', 2) AS n`)[0].n;
      const [r] = await tx<{ id: string }[]>`INSERT INTO warehouses ${tx({ ...row, tenant_id: ctx.tenantId, code: c, created_by: ctx.userId })} RETURNING id`;
      return r.id;
    });
    revalidatePath('/warehouses');
    redirect(`/warehouses/${id}?saved=1`);
  });
}

const binSchema = z.object({
  warehouseId: reqId(), id: idField,
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{0,19}$/, 'Bin code, e.g. A-01-03.'),
  description: optional(120), status: status('active', 'inactive'),
});
export async function saveBinAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('warehouses.manage');
    const p = parseForm(binSchema, fd); if (!p.ok) return p.state;
    const d = p.data;
    await write(ctx, async (tx) => {
      if (!(await warehouseVisible(tx, ctx, d.warehouseId))) throw new UserError('Warehouse not found.');
      const r = d.id
        ? await tx`UPDATE warehouse_bins SET code = ${d.code}, description = ${d.description ?? ''}, status = ${d.status} WHERE id = ${d.id} AND warehouse_id = ${d.warehouseId} RETURNING id`
        : await tx`INSERT INTO warehouse_bins (tenant_id, warehouse_id, code, description) VALUES (${ctx.tenantId}, ${d.warehouseId}, ${d.code}, ${d.description ?? ''}) RETURNING id`;
      if (!r.length) throw new UserError('Bin not found.');
    });
    revalidatePath(`/warehouses/${d.warehouseId}`);
    return { ok: `Bin ${d.code} saved.` };
  });
}

// ---------- outlets ----------
const outletSchema = z.object({
  id: idField, code: code('Code'), name: req('Outlet name'), brandId: optId,
  outletType: z.enum(['cart', 'kiosk', 'store', 'restaurant', 'cloud_kitchen', 'other']),
  ownership: z.enum(['franchise', 'company']),
  franchiseOwnerId: optId, supplyWarehouseId: optId,
  creditLimit: optNum('Credit limit'), paymentTermsDays: optNum('Credit days', { int: true }).refine((v) => v === undefined || v <= 180, 'At most 180 days.'),
  address: optional(300), locality: optional(80), state, city: optional(60), pincode, gstin, phone: mobile,
  openedOn: z.string().trim().refine((v) => v === '' || !Number.isNaN(Date.parse(v)), 'Enter a valid date.').transform((v) => v || undefined),
  status: status('active', 'inactive', 'closed'),
});
export async function saveOutletAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('outlets.manage');
    const p = parseForm(outletSchema, fd); if (!p.ok) return p.state;
    const d = p.data;
    const id = await write(ctx, async (tx) => {
      if (d.id && !(await outletVisible(tx, ctx, d.id))) throw new UserError('Outlet not found.');
      const brandId = await brandIdOrOnly(tx, d.brandId);
      const [cur] = d.id ? await tx<{ status: string }[]>`SELECT status FROM outlets WHERE id = ${d.id}` : [];
      if (d.status === 'active' && cur?.status !== 'active') await assertLimit(tx, ctx, 'max_outlets');
      const row = {
        name: d.name, brand_id: brandId, outlet_type: d.outletType, ownership: d.ownership,
        franchise_owner_id: d.ownership === 'franchise' ? d.franchiseOwnerId ?? null : null,
        supply_warehouse_id: d.supplyWarehouseId ?? null, address: d.address ?? null, locality: d.locality ?? null,
        state: d.state ?? null, city: d.city ?? null, pincode: d.pincode ?? null, gstin: d.gstin ?? null, phone: d.phone ?? null,
        opened_on: d.openedOn ?? null, status: d.status, credit_limit: d.creditLimit ?? null, payment_terms_days: d.paymentTermsDays ?? 7,
      };
      if (d.id) { await tx`UPDATE outlets SET ${tx({ ...row, ...(d.code ? { code: d.code } : {}) })} WHERE id = ${d.id}`; return d.id; }
      const c = d.code ?? (await tx<{ n: string }[]>`SELECT next_number('outlet', 'OUT-', 3) AS n`)[0].n;
      const [r] = await tx<{ id: string }[]>`INSERT INTO outlets ${tx({ ...row, tenant_id: ctx.tenantId, code: c, created_by: ctx.userId })} RETURNING id`;
      return r.id;
    });
    revalidatePath('/outlets');
    redirect(`/outlets/${id}?saved=1`);
  });
}

// ---------- staff location scope ----------
export async function saveMemberScopeAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('users.manage');
    const membershipId = z.uuid().parse(fd.get('membershipId'));
    const ids = (k: string) => z.array(z.uuid()).parse(fd.getAll(k).map(String));
    const outletIds = ids('outletIds'), warehouseIds = ids('warehouseIds');
    await withTenant(ctx, async (tx) => {
      const [m] = await tx<{ user_id: string; role_code: string | null; permissions: string[] }[]>`
        SELECT m.user_id, r.code AS role_code, r.permissions FROM memberships m JOIN roles r ON r.id = m.role_id WHERE m.id = ${membershipId}`;
      if (!m) throw new UserError('Staff member not found.');
      if (m.user_id === ctx.userId) throw new UserError('You cannot change your own access.');
      // Non-admins may only hand out places they have themselves (an empty list means "all places").
      if (ctx.role.code !== 'brand_admin') {
        if (m.role_code === 'brand_admin' || m.permissions.some((k) => !ctx.permissions.includes(k)))
          throw new UserError('This person has access that you do not have, so only a Brand Admin can change their places.');
        const mine = ctx.scope;
        const within = (picked: string[], own: string[]) => own.length === 0 || (picked.length > 0 && picked.every((x) => own.includes(x)));
        if (!within(outletIds, mine.outletIds) || !within(warehouseIds, mine.warehouseIds))
          throw new UserError('You can only give access to outlets and warehouses that you have yourself.');
      }
      const [{ o }] = await tx<{ o: number }[]>`SELECT count(*)::int AS o FROM outlets WHERE id = ANY(${outletIds}::uuid[])`;
      const [{ w }] = await tx<{ w: number }[]>`SELECT count(*)::int AS w FROM warehouses WHERE id = ANY(${warehouseIds}::uuid[])`;
      if (o !== outletIds.length || w !== warehouseIds.length) throw new UserError('Some selected locations were not found.');
      await tx`UPDATE memberships SET outlet_ids = ${outletIds}::uuid[], warehouse_ids = ${warehouseIds}::uuid[] WHERE id = ${membershipId}`;
    });
    revalidatePath(`/users/${membershipId}`);
    return { ok: 'Locations saved.' };
  });
}

// ---------- documents ----------
const UPLOAD_PERMISSION: Record<EntityType, Permission> = {
  vendor: 'vendors.manage', product: 'products.manage', warehouse: 'warehouses.manage', outlet: 'outlets.manage', tenant: 'settings.manage',
  purchase_invoice: 'payments.record', vendor_payment: 'payments.record', goods_receipt: 'purchase.receive', franchise_payment: 'payments.record',
  investigation: 'risk.investigate', expense: 'expenses.approve', // the bill photo itself is saved with the expense
};
const ENTITY_TABLE: Record<EntityType, string> = { vendor: 'vendors', product: 'products', warehouse: 'warehouses', outlet: 'outlets', tenant: 'tenants',
  purchase_invoice: 'purchase_invoices', vendor_payment: 'vendor_payments', goods_receipt: 'goods_receipts', franchise_payment: 'franchise_payments',
  investigation: 'investigations', expense: 'expenses' };

/** Bind entityType + entityId on the server: uploadDocumentAction.bind(null, 'vendor', id). */
export async function uploadDocumentAction(entityType: EntityType, entityId: string, _: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    // Bound args still come from the client: an unknown type would skip the permission check below.
    if (!z.enum(Object.keys(ENTITY_TABLE) as [EntityType]).safeParse(entityType).success || !z.uuid().safeParse(entityId).success) throw new UserError('Record not found.');
    const ctx = await requireTenant(UPLOAD_PERMISSION[entityType]);
    const file = fd.get('file');
    if (!(file instanceof File)) throw new UserError('Please choose a file.');
    const label = String(fd.get('label') ?? '').slice(0, 100);
    await withTenant(ctx, async (tx) => {
      const [exists] = await tx`SELECT 1 FROM ${tx(ENTITY_TABLE[entityType])} WHERE id = ${entityId}`;
      if (!exists) throw new UserError('Record not found.');
      const [g] = entityType === 'goods_receipt' ? await tx<{ w: string }[]>`SELECT warehouse_id AS w FROM goods_receipts WHERE id = ${entityId}` : [];
      const visible = entityType === 'warehouse' ? await warehouseVisible(tx, ctx, entityId)
        : entityType === 'outlet' ? await outletVisible(tx, ctx, entityId)
        : g ? await warehouseVisible(tx, ctx, g.w) : true;
      if (!visible) throw new UserError('Record not found.');
      const docId = await saveDocument(tx, { tenantId: ctx.tenantId, userId: ctx.userId, entityType, entityId, label, file });
      if (entityType === 'product' && label === 'Product photo') await tx`UPDATE products SET image_document_id = ${docId} WHERE id = ${entityId}`;
    });
    revalidatePath(`/${ENTITY_TABLE[entityType]}/${entityId}`);
    return { ok: 'File uploaded.' };
  });
}
