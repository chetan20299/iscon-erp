'use server';
// Outlet reorder levels (migration 0019). Head Office or area managers (inventory.reorder), outlets in their scope only.
// Reorder suggestions themselves need no action: Stock → Low stock links to the purchase request / outlet order forms
// pre-filled by lib/reorder.ts, and the existing create actions save them once the user sends.
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { withTenant } from '@/lib/db';
import { UserError } from '@/lib/errors';
import { runAction, type FormState } from '@/lib/forms';
import { parseLevels, saveOutletLevels } from '@/lib/reorder';
import { requireTenant } from '@/lib/session';

export async function saveOutletReorderAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('inventory.reorder');
    const outletId = z.uuid().safeParse(fd.get('outletId'));
    if (!outletId.success) throw new UserError('Please reload the page and try again.');
    const levels = parseLevels(fd);
    const n = await withTenant(ctx, (tx) => saveOutletLevels(tx, ctx, outletId.data, levels));
    revalidatePath(`/outlets/${outletId.data}`, 'layout');
    revalidatePath('/stock');
    return { ok: n ? `Saved ${n} item${n === 1 ? '' : 's'}.` : 'Nothing changed.' };
  });
}
