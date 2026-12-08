'use server';
// Stock movements. Every action: permission + location scope check, Zod validation, one transaction,
// idempotency key (a double tap or retry never posts twice), and a plain message when stock is short.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { withTenant, type Tx } from '@/lib/db';
import { UserError } from '@/lib/errors';
import { runAction, type FormState } from '@/lib/forms';
import { getT, translateMessage } from '@/lib/i18n/server';
import {
  ADJUST_REASONS, ISSUE_REASONS, MANUAL_MOVEMENTS, WASTAGE_REASONS, allLocations, batchFor, createMovement, myLocations, post,
  requireLocation, stockCatalog, type CatalogItem, type Location,
} from '@/lib/inventory';
import { can, type Permission } from '@/lib/permissions';
import { requireTenant, type TenantContext } from '@/lib/session';

const MAX_LINES = 200;
const pos = (label: string) => z.coerce.number({ error: `${label}: enter a number.` }).positive(`${label} must be more than 0.`).max(1e9, `${label} is too large.`);
const lineBase = { productId: z.uuid('Choose a product.'), unitId: z.uuid('Choose a unit.') };
const dateStr = z.string().trim().optional().transform((v) => v || undefined)
  .refine((v) => v === undefined || /^\d{4}-\d{2}-\d{2}$/.test(v), 'Enter a valid date.');

const inLine = z.object({
  ...lineBase, qty: pos('Quantity'),
  unitCost: z.coerce.number({ error: 'Cost: enter a number.' }).min(0, 'Cost cannot be negative.').max(1e9),
  batchNo: z.string().trim().max(40).optional().transform((v) => v || undefined)
    .refine((v) => v === undefined || /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,39}$/.test(v), 'Batch: letters, numbers, / - _ . only.'),
  expiryDate: dateStr, mfgDate: dateStr,
});
const outLine = z.object({ ...lineBase, qty: pos('Quantity') });
const adjustLine = z.object({ ...lineBase, qty: pos('Quantity'), direction: z.enum(['in', 'out']), unitCost: z.coerce.number().min(0).optional() });
const countLine = z.object({ productId: z.uuid(), unitId: z.uuid(), counted: z.coerce.number({ error: 'Counted: enter a number.' }).min(0, 'Count cannot be negative.').max(1e9) });

const header = z.object({
  key: z.uuid('Please reload the page and try again.'),
  location: z.string().min(1, 'Choose a location.'),
  reason: z.string().trim().max(100).optional().transform((v) => v || undefined),
  reference: z.string().trim().max(60).optional().transform((v) => v || undefined),
  notes: z.string().trim().max(1000).optional().transform((v) => v || ''),
});

async function parseLines<T extends z.ZodType>(schema: T, fd: FormData): Promise<z.infer<T>[]> {
  let raw: unknown;
  try { raw = JSON.parse(String(fd.get('lines') ?? '[]')); } catch { throw new UserError('Could not read the items. Please reload and try again.'); }
  if (!Array.isArray(raw) || raw.length === 0) throw new UserError('Add at least one item.');
  if (raw.length > MAX_LINES) throw new UserError(`Up to ${MAX_LINES} items at a time.`);
  const out: z.infer<T>[] = [];
  for (const [i, l] of raw.entries()) {
    const r = schema.safeParse(l);
    if (!r.success) {
      // The line's own message is translated here; runAction only matches whole messages.
      const t = await getT();
      throw new UserError(t('err.stock.item', { n: i + 1, msg: translateMessage(t, r.error.issues[0]?.message ?? 'please check it.') }));
    }
    out.push(r.data);
  }
  return out;
}

function parseHeader(fd: FormData) {
  const r = header.safeParse(Object.fromEntries(fd));
  if (!r.success) throw new UserError(r.error.issues[0]?.message ?? 'Please check the form.');
  return r.data;
}

/** Resolves product + entered unit; returns quantity in stock units. */
function resolve(cat: CatalogItem[], productId: string, unitId: string, qty: number) {
  const p = cat.find((c) => c.id === productId);
  if (!p) throw new UserError('One of the items is not a stock item any more. Reload the page.');
  const u = p.units.find((x) => x.id === unitId);
  if (!u) throw new UserError(`${p.name}: choose one of its units.`);
  return { p, u, stockQty: qty * u.factor };
}

async function gate(permission: Permission | Permission[]) {
  const perms = Array.isArray(permission) ? permission : [permission];
  const ctx = await requireTenant();
  if (!perms.some((p) => can(ctx.permissions, p))) throw new UserError('You do not have permission for this.');
  return ctx;
}

async function finish(ctx: TenantContext, fn: (tx: Tx, locs: Location[], cat: CatalogItem[]) => Promise<{ id: string }>): Promise<never> {
  const { id } = await withTenant(ctx, async (tx) => fn(tx, await myLocations(tx, ctx), await stockCatalog(tx)));
  revalidatePath('/stock', 'layout');
  revalidatePath('/dashboard');
  redirect(`/stock/movements/${id}?posted=1`);
}

// ---------- stock in / opening stock ----------
export async function stockInAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('inventory.move');
    const h = parseHeader(fd);
    const opening = fd.get('opening') === 'on';
    const lines = await parseLines(inLine, fd);
    return finish(ctx, async (tx, locs, cat) => {
      const loc = requireLocation(locs, h.location);
      const mv = await createMovement(tx, ctx, { key: h.key, type: opening ? 'opening' : 'stock_in', to: loc, reason: h.reason, reference: h.reference, notes: h.notes });
      if (mv.duplicate) return mv;
      for (const l of lines) {
        const { p, u, stockQty } = resolve(cat, l.productId, l.unitId, l.qty);
        if (p.trackBatches && !l.batchNo) throw new UserError(`${p.name} needs a batch number.`);
        if (p.trackExpiry && !l.expiryDate) throw new UserError(`${p.name} needs an expiry date.`);
        const batchId = l.batchNo ? await batchFor(tx, ctx, p.id, l.batchNo, l.expiryDate, l.mfgDate) : null;
        await post(tx, { movementId: mv.id, productId: p.id, productName: p.name, stockUnit: p.stockUnit, loc,
          qty: stockQty, unitCost: l.unitCost / u.factor, batchId, enteredQty: l.qty, enteredUnitId: u.id });
      }
      return mv;
    });
  });
}

// ---------- used / wastage ----------
export async function stockOutAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const kind = fd.get('kind') === 'issue' ? 'issue' : 'wastage';
    const ctx = await gate(kind === 'issue' ? 'inventory.move' : ['inventory.wastage', 'inventory.adjust']);
    const h = parseHeader(fd);
    const allowed = kind === 'issue' ? ISSUE_REASONS : WASTAGE_REASONS;
    if (!h.reason || !allowed.includes(h.reason)) throw new UserError('Choose a reason.');
    if (h.reason === 'Other' && !h.notes) throw new UserError('Write a short note for "Other".');
    const lines = await parseLines(outLine, fd);
    return finish(ctx, async (tx, locs, cat) => {
      const loc = requireLocation(locs, h.location);
      const mv = await createMovement(tx, ctx, { key: h.key, type: kind, from: loc, reason: h.reason, reference: h.reference, notes: h.notes });
      if (mv.duplicate) return mv;
      for (const l of lines) {
        const { p, u, stockQty } = resolve(cat, l.productId, l.unitId, l.qty);
        await post(tx, { movementId: mv.id, productId: p.id, productName: p.name, stockUnit: p.stockUnit, loc, qty: -stockQty, enteredQty: l.qty, enteredUnitId: u.id });
      }
      return mv;
    });
  });
}

// ---------- transfer ----------
export async function transferAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('inventory.move');
    const h = parseHeader(fd);
    const lines = await parseLines(outLine, fd);
    return finish(ctx, async (tx, locs, cat) => {
      const from = requireLocation(locs, h.location, 'source');
      const to = requireLocation(await allLocations(tx), String(fd.get('toLocation') ?? ''), 'destination');
      if (from.key === to.key) throw new UserError('Source and destination must be different.');
      const mv = await createMovement(tx, ctx, { key: h.key, type: 'transfer', from, to, reference: h.reference, notes: h.notes });
      if (mv.duplicate) return mv;
      for (const l of lines) {
        const { p, u, stockQty } = resolve(cat, l.productId, l.unitId, l.qty);
        // Out of the source (FEFO by batch), then the same batches and cost into the destination.
        const taken = await post(tx, { movementId: mv.id, productId: p.id, productName: p.name, stockUnit: p.stockUnit, loc: from, qty: -stockQty, enteredQty: l.qty, enteredUnitId: u.id });
        for (const t of taken) {
          await post(tx, { movementId: mv.id, productId: p.id, productName: p.name, stockUnit: p.stockUnit, loc: to,
            qty: -Number(t.qty), unitCost: Number(t.unit_cost), batchId: t.batch_id, enteredQty: l.qty, enteredUnitId: u.id });
        }
      }
      return mv;
    });
  });
}

// ---------- adjustment ----------
export async function adjustAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('inventory.adjust');
    const h = parseHeader(fd);
    if (!h.reason || !ADJUST_REASONS.includes(h.reason)) throw new UserError('Choose a reason.');
    if (!h.notes) throw new UserError('Write a short note explaining the adjustment. It is kept in the audit trail.');
    const lines = await parseLines(adjustLine, fd);
    return finish(ctx, async (tx, locs, cat) => {
      const loc = requireLocation(locs, h.location);
      const mv = await createMovement(tx, ctx, { key: h.key, type: 'adjustment', to: loc, reason: h.reason, reference: h.reference, notes: h.notes });
      if (mv.duplicate) return mv;
      for (const l of lines) {
        const { p, u, stockQty } = resolve(cat, l.productId, l.unitId, l.qty);
        let batchId: string | null = null;
        if (l.direction === 'in' && p.trackBatches) batchId = await batchFor(tx, ctx, p.id, 'ADJ-' + mv.number);
        await post(tx, { movementId: mv.id, productId: p.id, productName: p.name, stockUnit: p.stockUnit, loc,
          qty: l.direction === 'in' ? stockQty : -stockQty, unitCost: l.unitCost !== undefined ? l.unitCost / u.factor : null,
          batchId, enteredQty: l.qty, enteredUnitId: u.id });
      }
      return mv;
    });
  });
}

// ---------- physical count ----------
export async function countAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('inventory.count');
    const h = parseHeader(fd);
    const lines = await parseLines(countLine, fd);
    if (new Set(lines.map((l) => l.productId)).size !== lines.length) throw new UserError('An item is listed twice. Count each item once.');
    return finish(ctx, async (tx, locs, cat) => {
      const loc = requireLocation(locs, h.location);
      const mv = await createMovement(tx, ctx, { key: h.key, type: 'count', to: loc, notes: h.notes });
      if (mv.duplicate) return mv;
      for (const l of lines) {
        const { p, stockQty } = resolve(cat, l.productId, l.unitId, l.counted);
        // The app role cannot lock balance rows (no UPDATE right); stock_post() locks them and we check the result below.
        const [b] = await tx<{ qty: string; avg_cost: string }[]>`
          SELECT qty, avg_cost FROM stock_balances WHERE product_id = ${p.id} AND location_type = ${loc.type} AND location_id = ${loc.id}`;
        const expected = Number(b?.qty ?? 0);
        const cost = Number(b?.avg_cost ?? 0) || p.defaultCost;
        await tx`INSERT INTO stock_count_lines (tenant_id, movement_id, product_id, expected_qty, counted_qty, unit_cost)
                 VALUES (${ctx.tenantId}, ${mv.id}, ${p.id}, ${expected}, ${stockQty}, ${cost})`;
        const diff = Number((stockQty - expected).toFixed(4));
        if (diff === 0) continue;
        let batchId: string | null = null;
        if (diff > 0 && p.trackBatches) batchId = await batchFor(tx, ctx, p.id, 'CNT-' + mv.number);
        const posted = await post(tx, { movementId: mv.id, productId: p.id, productName: p.name, stockUnit: p.stockUnit, loc, qty: diff, unitCost: cost, batchId });
        // Another entry changed this item between our read and our post: the difference would be wrong, so nothing is saved.
        if (Math.abs(Number(posted.at(-1)?.balance_after) - stockQty) > 0.0001) {
          throw new UserError(`${p.name} changed at ${loc.name} while you were counting. Nothing was saved — please submit the count again.`);
        }
      }
      return mv;
    });
  });
}

// ---------- reversal ----------
export async function reverseMovementAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await gate('inventory.adjust');
    const id = z.uuid().parse(fd.get('movementId'));
    const key = z.uuid().parse(fd.get('key'));
    const note = String(fd.get('notes') ?? '').trim().slice(0, 1000);
    if (note.length < 3) throw new UserError('Write why this entry is being reversed.');
    return finish(ctx, async (tx, locs) => {
      const [m] = await tx<{ id: string; number: string; movement_type: string }[]>`SELECT id, number, movement_type FROM stock_movements WHERE id = ${id}`;
      if (!m) throw new UserError('Entry not found.');
      if (m.movement_type === 'reversal') throw new UserError('A reversal cannot be reversed. Make a new entry instead.');
      if (!MANUAL_MOVEMENTS.includes(m.movement_type)) throw new UserError('This entry belongs to a purchase or an outlet order. Correct it there, or make a stock adjustment.');
      const [done] = await tx`SELECT number FROM stock_movements WHERE reverses_movement_id = ${id}`;
      if (done) throw new UserError(`Already reversed by ${done.number}.`);
      const lines = await tx<{ product_id: string; name: string; unit: string; location_type: 'warehouse' | 'outlet'; location_id: string; batch_id: string | null; qty: string; unit_cost: string }[]>`
        SELECT l.product_id, p.name, u.code AS unit, l.location_type, l.location_id, l.batch_id, l.qty, l.unit_cost
        FROM stock_ledger l JOIN products p ON p.id = l.product_id JOIN units u ON u.id = p.stock_unit_id
        WHERE l.movement_id = ${id} ORDER BY l.qty ASC, l.id`; // put stock back before taking it out again
      for (const l of lines) {
        if (!locs.some((x) => x.type === l.location_type && x.id === l.location_id)) throw new UserError('This entry touches a place you are not assigned to.');
      }
      const mv = await createMovement(tx, ctx, { key, type: 'reversal', reverses: id, reference: m.number, notes: note,
        to: { type: lines[0]?.location_type ?? 'warehouse', id: lines[0]?.location_id ?? locs[0].id } });
      if (mv.duplicate) return mv;
      for (const l of lines) {
        const name = locs.find((x) => x.id === l.location_id)?.name;
        await post(tx, { movementId: mv.id, productId: l.product_id, productName: l.name, stockUnit: l.unit,
          loc: { type: l.location_type, id: l.location_id, name }, qty: -Number(l.qty), unitCost: Number(l.unit_cost), batchId: l.batch_id });
      }
      return mv;
    });
  });
}

