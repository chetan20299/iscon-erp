'use server';
// Phase 7 expenses: record (with bill photo), approve / reject / reverse, monthly templates, budgets, approval limit.
// Every action: permission + plan feature + scope (inside lib/expenses), Zod validation, one transaction, idempotency.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { withTenant } from '@/lib/db';
import { saveDocument } from '@/lib/documents';
import { UserError } from '@/lib/errors';
import { DuplicateExpense, addRecurring, canAttachBill, decideExpense, expenseScope, recordExpense, saveCategory, setBudget } from '@/lib/expenses';
import { runAction, stickyValues, type FormState } from '@/lib/forms';
import { requireTenant } from '@/lib/session';

const amount = (label: string) => z.coerce.number({ error: `${label}: enter an amount.` }).min(0, `${label} cannot be negative.`).max(1e8, `${label} is too large.`);
const optText = (max: number) => z.string().trim().max(max).optional().transform((v) => v || undefined);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the date.');
const blankZero = (label: string) => z.preprocess((v) => (v === '' || v == null ? 0 : v), amount(label));

function parse<T extends z.ZodType>(schema: T, fd: FormData): z.infer<T> {
  const r = schema.safeParse(Object.fromEntries(fd));
  if (!r.success) throw new UserError(r.error.issues[0]?.message ?? 'Please check the form.');
  return r.data;
}
function done(path: string): never {
  revalidatePath('/expenses', 'layout');
  revalidatePath('/reports/pnl');
  revalidatePath('/dashboard');
  redirect(path);
}

export async function recordExpenseAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('expenses.record', 'expenses');
    const h = parse(z.object({
      key: z.uuid('Please reload the page and try again.'), location: z.string().min(1, 'Choose the place.'), categoryId: z.uuid('Choose a category.'),
      date, amount: amount('Amount'), gst: blankZero('GST'), method: z.string().min(1, 'Choose how it was paid.'),
      paidTo: z.string().trim().min(1, 'Enter who was paid.').max(120, 'Paid to is too long.'), reference: optText(60), notes: optText(1000),
      confirmDuplicate: z.string().optional(),
    }), fd);
    const file = fd.get('bill');
    let r: Awaited<ReturnType<typeof recordExpense>>;
    try {
      r = await withTenant(ctx, async (tx) => {
        const e = await recordExpense(tx, ctx, { ...h, confirmDuplicate: h.confirmDuplicate === 'on' });
        if (!e.replay && file instanceof File && file.size > 0) {
          const docId = await saveDocument(tx, { tenantId: ctx.tenantId, userId: ctx.userId, entityType: 'expense', entityId: e.id, label: 'Bill', file });
          await tx`UPDATE expenses SET bill_document_id = ${docId} WHERE id = ${e.id}`;
        }
        return e;
      });
    } catch (e) {
      if (e instanceof DuplicateExpense) return { error: e.message, values: stickyValues(fd), data: { duplicate: e.number } };
      throw e;
    }
    done(`/expenses/${r.id}?saved=1`);
  });
}

/** Bill photo added after saving. Bind the id on the server: attachExpenseBillAction.bind(null, id). */
export async function attachExpenseBillAction(id: string, _: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant(undefined, 'expenses');
    if (!z.uuid().safeParse(id).success) throw new UserError('Expense not found.');
    const file = fd.get('file');
    if (!(file instanceof File) || file.size === 0) throw new UserError('Please choose a photo or PDF.');
    await withTenant(ctx, async (tx) => {
      if (!(await canAttachBill(tx, ctx, id))) throw new UserError('You cannot add a bill to this expense, or it already has one.');
      const docId = await saveDocument(tx, { tenantId: ctx.tenantId, userId: ctx.userId, entityType: 'expense', entityId: id, label: 'Bill', file });
      await tx`UPDATE expenses SET bill_document_id = ${docId} WHERE id = ${id} AND bill_document_id IS NULL`;
    });
    revalidatePath(`/expenses/${id}`);
    return { ok: 'Bill added.' };
  });
}

/** Add (no id), rename (id + name) or turn on/off (id + status) an expense category. */
export async function saveCategoryAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant(undefined, 'expenses');
    const h = parse(z.object({
      id: z.uuid().optional(), name: z.string().max(60, 'Category name is too long.').optional(), status: z.enum(['active', 'archived']).optional(),
    }), fd);
    await withTenant(ctx, (tx) => saveCategory(tx, ctx, h));
    revalidatePath('/expenses', 'layout');
    return { ok: h.status === 'archived' ? 'Category turned off.' : h.status === 'active' ? 'Category turned on.' : h.id ? 'Category renamed.' : 'Category added.' };
  });
}

export async function decideExpenseAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('expenses.approve', 'expenses');
    const h = parse(z.object({ id: z.uuid(), decision: z.enum(['approved', 'rejected', 'reversed']), note: optText(500) }), fd);
    await withTenant(ctx, (tx) => decideExpense(tx, ctx, h.id, h.decision, h.note));
    done(`/expenses/${h.id}`);
  });
}

export async function addRecurringAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('expenses.approve', 'expenses');
    const h = parse(z.object({
      name: z.string().trim().min(2, 'Enter a name, e.g. “Shop rent”.').max(80), location: z.string().min(1, 'Choose the place.'), categoryId: z.uuid('Choose a category.'),
      amount: amount('Amount'), gst: blankZero('GST'), method: z.string().min(1), paidTo: z.string().trim().min(1, 'Enter who is paid.').max(120),
      day: z.coerce.number().int('Day must be a whole number.'), startsOn: date,
    }), fd);
    await withTenant(ctx, (tx) => addRecurring(tx, ctx, h));
    done('/expenses?tab=recurring&saved=1');
  });
}

export async function stopRecurringAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('expenses.approve', 'expenses');
    const h = parse(z.object({ id: z.uuid() }), fd);
    await withTenant(ctx, async (tx) => {
      const [r] = await tx`UPDATE recurring_expenses e SET status = 'stopped', stopped_by = ${ctx.userId}, stopped_at = now()
                           WHERE e.id = ${h.id} AND e.status = 'active' AND ${expenseScope(tx, ctx)} RETURNING e.id`;
      if (!r) throw new UserError('Not found, or already stopped. Reload the page.');
    });
    done('/expenses?tab=recurring');
  });
}

export async function setBudgetAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('expenses.approve', 'expenses');
    const h = parse(z.object({ period: z.string(), location: z.string().min(1, 'Choose the place.'), categoryId: z.uuid('Choose a category.'), amount: amount('Budget') }), fd);
    await withTenant(ctx, (tx) => setBudget(tx, ctx, h));
    done(`/expenses?tab=budgets&month=${h.period}&saved=1`);
  });
}

export async function saveExpenseSettingsAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('settings.manage', 'expenses');
    const h = parse(z.object({ autoApproveBelow: blankZero('Limit') }), fd);
    await withTenant(ctx, (tx) => tx`
      INSERT INTO expense_settings (tenant_id, auto_approve_below) VALUES (${ctx.tenantId}, ${h.autoApproveBelow})
      ON CONFLICT (tenant_id) DO UPDATE SET auto_approve_below = EXCLUDED.auto_approve_below, updated_at = now()`);
    done('/expenses?tab=budgets&saved=1');
  });
}
