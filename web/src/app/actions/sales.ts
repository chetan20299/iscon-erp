'use server';
// Phase 6: recipes (new version on every change), outlet sales (entered, imported), reversal and POS keys.
// Every action: permission + plan feature + outlet scope, Zod validation, one transaction, idempotency.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { withTenant, type Tx } from '@/lib/db';
import { UserError } from '@/lib/errors';
import { runAction, type FormState } from '@/lib/forms';
import type { T } from '@/lib/i18n';
import { getT, translateMessage } from '@/lib/i18n/server';
import { myLocations } from '@/lib/inventory';
import { can } from '@/lib/permissions';
import { hasFeature } from '@/lib/plans';
import { istToday, postSale } from '@/lib/sales';
import { isOutletOnly, outletVisible } from '@/lib/scope';
import { requireTenant, type TenantContext } from '@/lib/session';

// Messages in the user's language: every schema is built per request with `t`.
const num = (t: T, label: string, max = 1e6) => z.coerce.number({ error: t('err.sales.nan', { label }) })
  .min(0, t('err.sales.negative', { label })).max(max, t('err.sales.tooLarge', { label }));
const optText = (max: number) => z.string().trim().max(max).optional().transform((v) => v || undefined);
const date = (t: T) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, t('err.sales.enterDate'));

function parse<S extends z.ZodType>(t: T, schema: S, fd: FormData): z.infer<S> {
  const r = schema.safeParse(Object.fromEntries(fd));
  if (!r.success) throw new UserError(r.error.issues[0]?.message ?? t('err.sales.checkForm'));
  return r.data;
}
function jsonLines<S extends z.ZodType>(t: T, schema: S, fd: FormData, max = 300): z.infer<S>[] {
  let raw: unknown;
  try { raw = JSON.parse(String(fd.get('lines') ?? '[]')); } catch { throw new UserError(t('err.sales.readItems')); }
  if (!Array.isArray(raw) || raw.length === 0) throw new UserError(t('err.sales.addOne'));
  if (raw.length > max) throw new UserError(t('err.sales.upTo', { max }));
  return raw.map((l, i) => {
    const r = schema.safeParse(l);
    if (!r.success) throw new UserError(t('err.sales.itemN', { n: i + 1, msg: r.error.issues[0]?.message ?? t('err.sales.checkIt') }));
    return r.data;
  });
}
function refresh() {
  revalidatePath('/sales', 'layout');
  revalidatePath('/recipes', 'layout');
  revalidatePath('/dashboard');
}
/** Outlets this person may enter sales for: their own places; Head Office staff any outlet in scope. */
async function canSellAt(tx: Tx, ctx: TenantContext, outletId: string) {
  if ((await myLocations(tx, ctx)).some((l) => l.type === 'outlet' && l.id === outletId)) return true;
  return can(ctx.permissions, 'sales.import') && outletVisible(tx, ctx, outletId);
}

// ---------- recipes ----------
export async function saveRecipeAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('recipes.manage', 'recipes');
    const t = await getT();
    const h = parse(t, z.object({ productId: z.uuid(), yieldQty: num(t, t('err.sales.makes')).refine((v) => v > 0, t('err.sales.makesPositive')), notes: optText(1000) }), fd);
    const ls = jsonLines(t, z.object({ productId: z.uuid(t('err.sales.chooseMaterial')), unitId: z.uuid(t('err.sales.chooseUnit')),
      qty: num(t, t('sales.rf.qty')).refine((v) => v > 0, t('err.sales.qtyPositive')), wastage: num(t, t('err.sales.lossLabel'), 100).default(0) }), fd, 100);
    if (new Set(ls.map((l) => l.productId)).size !== ls.length) throw new UserError(t('err.sales.twice'));
    if (ls.some((l) => l.productId === h.productId)) throw new UserError(t('err.sales.selfMaterial'));
    await withTenant(ctx, async (tx) => {
      const [p] = await tx`SELECT id, name, is_sellable FROM products WHERE id = ${h.productId} FOR UPDATE`;
      if (!p?.is_sellable) throw new UserError(t('err.sales.menuOnly'));
      // Unit factors come from the product, never from the form.
      const units = await tx<{ product_id: string; unit_id: string; factor: string; name: string }[]>`
        SELECT p.id AS product_id, p.stock_unit_id AS unit_id, 1 AS factor, p.name FROM products p WHERE p.id = ANY(${ls.map((l) => l.productId)}::uuid[]) AND p.status = 'active'
        UNION ALL SELECT pu.product_id, pu.unit_id, pu.factor, '' FROM product_units pu WHERE pu.product_id = ANY(${ls.map((l) => l.productId)}::uuid[])`;
      const lines = ls.map((l) => {
        const u = units.find((x) => x.product_id === l.productId && x.unit_id === l.unitId);
        if (!u) throw new UserError(t('err.sales.unitInvalid'));
        return { ...l, factor: Number(u.factor) };
      });
      const [cur] = await tx<{ id: string; version: number }[]>`SELECT id, version FROM recipes WHERE product_id = ${h.productId} ORDER BY version DESC LIMIT 1`;
      await tx`UPDATE recipes SET status = 'retired', retired_at = now() WHERE product_id = ${h.productId} AND status = 'active'`;
      const [r] = await tx<{ id: string }[]>`INSERT INTO recipes (tenant_id, product_id, version, yield_qty, notes, created_by)
        VALUES (${ctx.tenantId}, ${h.productId}, ${(cur?.version ?? 0) + 1}, ${h.yieldQty}, ${h.notes ?? ''}, ${ctx.userId}) RETURNING id`;
      for (const [i, l] of lines.entries()) {
        await tx`INSERT INTO recipe_lines (tenant_id, recipe_id, line_no, product_id, qty, unit_id, factor, wastage_percent)
          VALUES (${ctx.tenantId}, ${r.id}, ${i + 1}, ${l.productId}, ${l.qty}, ${l.unitId}, ${l.factor}, ${l.wastage})`;
      }
    });
    refresh();
    redirect(`/recipes/${h.productId}?saved=1`);
  });
}

// ---------- sales entry ----------
export async function recordSalesAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('sales.record');
    const t = await getT();
    const amt = (l: string) => z.preprocess((v) => (v === '' ? undefined : v), num(t, l, 1e8).default(0));
    const h = parse(t, z.object({ key: z.uuid(t('err.sales.reload')), outletId: z.uuid(t('err.sales.chooseOutlet')), businessDate: date(t),
      discount: amt(t('sales.discount')), notes: optText(1000), cash: amt(t('sales.cash')), upi: amt(t('sales.upi')), card: amt(t('sales.card')), other: amt(t('sales.other')) }), fd);
    const ls = jsonLines(t, z.object({ productId: z.uuid(), qty: num(t, t('sales.rf.qty')) }), fd).filter((l) => l.qty > 0);
    if (!ls.length) throw new UserError(t('err.sales.enterOne'));
    const r = await withTenant(ctx, async (tx) => {
      if (!(await canSellAt(tx, ctx, h.outletId))) throw new UserError(t('err.sales.yourOutlet'));
      return postSale(tx, ctx, { key: h.key, outletId: h.outletId, businessDate: h.businessDate, source: 'manual', lines: ls, discount: h.discount,
        pay: { cash: h.cash, upi: h.upi, card: h.card, other: h.other }, notes: h.notes });
    });
    refresh();
    redirect(`/sales/${r.id}?saved=1`);
  });
}

export async function reverseSalesAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('sales.record');
    const t = await getT();
    const h = parse(t, z.object({ id: z.uuid(), note: optText(500) }), fd);
    if (!h.note) throw new UserError(t('err.sales.whyWrong'));
    await withTenant(ctx, async (tx) => {
      const [e] = await tx`SELECT id, outlet_id, status, business_date, created_by FROM sales_entries WHERE id = ${h.id}`;
      if (!e || !(await canSellAt(tx, ctx, e.outlet_id))) throw new UserError(t('err.sales.notFound'));
      if (e.status !== 'posted') throw new UserError(t('err.sales.alreadyReversed'));
      // Staff may undo their own entry on the same day; later corrections need someone who can adjust stock.
      const sameDay = e.created_by === ctx.userId && new Date(e.business_date).toISOString().slice(0, 10) >= istToday();
      if (!sameDay && !can(ctx.permissions, 'inventory.adjust')) throw new UserError(t('err.sales.ownToday'));
      await tx`UPDATE sales_entries SET status = 'reversed', status_note = ${h.note!}, status_by = ${ctx.userId}, status_at = now() WHERE id = ${h.id}`;
    });
    refresh();
    redirect(`/sales/${h.id}`);
  });
}

// ---------- file import (CSV) ----------
// Columns (header row, any order): date, outlet (code), item (SKU or exact name), qty, optional rate, optional bill.
// All-or-nothing; rows group into one entry per outlet + date + bill; the same file imported again posts nothing.
export async function importSalesAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('sales.import');
    const t = await getT();
    const file = fd.get('file');
    if (!(file instanceof File) || file.size === 0) throw new UserError(t('err.sales.chooseFile'));
    if (file.size > 2 * 1024 * 1024) throw new UserError(t('err.sales.fileBig'));
    const text = (await file.text()).replace(/^﻿/, '');
    const fileId = createHash('sha256').update(text).digest('hex').slice(0, 16);
    const rows = parseCsv(text);
    if (rows.length < 2) throw new UserError(t('err.sales.noRows'));
    if (rows.length > 5001) throw new UserError(t('err.sales.maxRows'));
    const head = rows[0].map((c) => c.trim().toLowerCase());
    const col = (n: string, need = true) => { const i = head.indexOf(n); if (i < 0 && need) throw new UserError(t('err.sales.missingCol', { col: n })); return i; };
    const [cDate, cOutlet, cItem, cQty, cRate, cBill] = [col('date'), col('outlet'), col('item'), col('qty'), col('rate', false), col('bill', false)];

    const result = await withTenant(ctx, async (tx) => {
      const outlets = await tx<{ id: string; code: string }[]>`SELECT o.id, o.code FROM outlets o`;
      const items = await tx<{ id: string; sku: string; name: string }[]>`SELECT id, sku, name FROM products WHERE is_sellable AND status = 'active'`;
      const groups = new Map<string, { outletId: string; date: string; bill?: string; lines: { productId: string; qty: number; rate?: number }[] }>();
      for (const [i, r] of rows.slice(1).entries()) {
        if (r.every((c) => !c.trim())) continue;
        const line = i + 2;
        const d = toIsoDate(r[cDate]);
        if (!d) throw new UserError(t('err.sales.rowDate', { line, value: r[cDate] }));
        const o = outlets.find((x) => x.code === r[cOutlet]?.trim().toUpperCase());
        if (!o) throw new UserError(t('err.sales.rowOutlet', { line, value: r[cOutlet] }));
        if (!(await canSellAt(tx, ctx, o.id))) throw new UserError(t('err.sales.rowNotYours', { line, code: o.code }));
        const key = r[cItem]?.trim() ?? '';
        const p = items.find((x) => x.sku === key.toUpperCase()) ?? items.find((x) => x.name.toLowerCase() === key.toLowerCase());
        if (!p) throw new UserError(t('err.sales.rowItem', { line, value: key }));
        const qty = Number(r[cQty]);
        if (!(qty > 0)) throw new UserError(t('err.sales.rowQty', { line }));
        const rate = cRate >= 0 && r[cRate]?.trim() ? Number(r[cRate]) : undefined;
        if (rate !== undefined && !(rate >= 0)) throw new UserError(t('err.sales.rowRate', { line }));
        const bill = cBill >= 0 ? r[cBill]?.trim() || undefined : undefined;
        const g = `${o.id}|${d}|${bill ?? ''}`;
        if (!groups.has(g)) groups.set(g, { outletId: o.id, date: d, bill, lines: [] });
        groups.get(g)!.lines.push({ productId: p.id, qty, rate });
      }
      let posted = 0, skipped = 0;
      for (const g of groups.values()) {
        try {
          const r = await postSale(tx, ctx, { key: randomUUID(), outletId: g.outletId, businessDate: g.date, source: 'import',
            externalRef: (g.bill ?? `file:${fileId}:${g.date}`).slice(0, 120), lines: g.lines, notes: `Imported from ${file.name.slice(0, 100)}` });
          if (r.duplicate) skipped++; else posted++;
        } catch (e) {
          if (e instanceof UserError) {
            // postSale (shared with the POS API) speaks English; translate its message here.
            throw new UserError(t('err.sales.groupFail', { where: g.bill ? t('err.sales.bill', { date: g.date, bill: g.bill }) : g.date, msg: translateMessage(t, e.message) }));
          }
          throw e;
        }
      }
      return { posted, skipped };
    });
    refresh();
    redirect(`/sales?imported=${result.posted}&skipped=${result.skipped}`);
  });
}

function parseCsv(text: string): string[][] {
  const out: string[][] = []; let row: string[] = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; continue; }
    if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); out.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); out.push(row); }
  return out;
}
function toIsoDate(v = ''): string | null {
  const s = v.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return s;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s); // Indian order: day/month/year
  if (!m) return null;
  const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

// ---------- POS keys ----------
export async function createApiKeyAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('settings.manage');
    const t = await getT();
    if (!hasFeature(ctx.subscription?.features, 'api_access')) throw new UserError(t('err.sales.noPos'));
    const h = parse(t, z.object({ name: z.string().trim().min(2, t('err.sales.keyName')).max(80) }), fd);
    const outletIds = fd.getAll('outletIds').map(String).filter((v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v));
    const id = randomBytes(4).toString('hex'), secret = randomBytes(24).toString('base64url');
    const key = `isk_${id}_${secret}`;
    await withTenant(ctx, async (tx) => {
      // An empty list means every outlet, so only an unscoped person may leave it empty (audit L2).
      const scoped = ctx.role.code === 'franchise_owner' || ctx.scope.outletIds.length > 0 || isOutletOnly(ctx);
      if (scoped && !outletIds.length) throw new UserError(t('err.sales.keyOutlets'));
      for (const o of outletIds) if (!(await outletVisible(tx, ctx, o))) throw new UserError(t('err.sales.manageOutlets'));
      await tx`INSERT INTO api_keys (tenant_id, name, prefix, key_hash, outlet_ids, created_by)
               VALUES (${ctx.tenantId}, ${h.name}, ${'isk_' + id}, ${createHash('sha256').update(key).digest('hex')}, ${outletIds}::uuid[], ${ctx.userId})`;
    });
    revalidatePath('/settings/api');
    return { ok: t('ok.sales.keyCreated'), data: { key } };
  });
}

export async function revokeApiKeyAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('settings.manage');
    const t = await getT();
    const h = parse(t, z.object({ id: z.uuid() }), fd);
    await withTenant(ctx, (tx) => tx`UPDATE api_keys SET revoked_at = now(), revoked_by = ${ctx.userId} WHERE id = ${h.id} AND revoked_at IS NULL`);
    revalidatePath('/settings/api');
    return { ok: t('ok.sales.keyRevoked') };
  });
}
