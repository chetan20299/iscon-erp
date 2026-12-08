'use server';
// Business details printed on invoices, receipts and vouchers: legal name, GSTIN, address, contact, terms and logo.
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { withTenant } from '@/lib/db';
import { saveDocument } from '@/lib/documents';
import { UserError } from '@/lib/errors';
import { email, optional, parseForm, phone, req, runAction, type FormState } from '@/lib/forms';
import { PATTERNS, STATES, isValidGstin } from '@/lib/india';
import { istToday } from '@/lib/sales';
import { requireTenant } from '@/lib/session';

const profile = z.object({
  name: req('Business name', 120).refine((v) => v.length >= 2, 'Business name is too short.'),
  legal_name: optional(160),
  gstin: z.string().optional().transform((v) => (v ?? '').trim().toUpperCase().replace(/\s+/g, ''))
    .refine((v) => v === '' || isValidGstin(v), 'GSTIN looks wrong. Please check all 15 characters.').transform((v) => v || null),
  address: optional(300),
  city: optional(80),
  state: z.string().trim().refine((v) => v === '' || (STATES as readonly string[]).includes(v), 'Choose a state from the list.').transform((v) => v || null),
  pincode: z.string().trim().refine((v) => v === '' || PATTERNS.pincode.test(v), 'PIN code must be 6 digits.').transform((v) => v || null),
  contact_phone: phone,
  contact_email: email,
  invoice_terms: z.string().trim().max(1000, 'Terms are too long (1000 characters).').default(''),
});

export async function saveBusinessProfileAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('settings.manage');
    const p = parseForm(profile, fd);
    if (!p.ok) return p.state;
    const d = p.data;
    await withTenant(ctx, (tx) => tx`
      UPDATE tenants SET name = ${d.name}, legal_name = ${d.legal_name ?? null}, gstin = ${d.gstin}, address = ${d.address ?? null}, city = ${d.city ?? null},
        state = ${d.state}, pincode = ${d.pincode}, contact_phone = ${d.contact_phone ?? null}, contact_email = ${d.contact_email}, invoice_terms = ${d.invoice_terms}
      WHERE id = ${ctx.tenantId}`);
    revalidatePath('/', 'layout');
    return { ok: 'Business details saved.' };
  });
}

export async function uploadLogoAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('settings.manage');
    const file = fd.get('file');
    if (!(file instanceof File)) throw new UserError('Please choose a file.');
    await withTenant(ctx, async (tx) => {
      const id = await saveDocument(tx, { tenantId: ctx.tenantId, userId: ctx.userId, entityType: 'tenant', entityId: ctx.tenantId, label: 'Business logo', file });
      const [d] = await tx`SELECT mime_type FROM documents WHERE id = ${id}`;
      if (d.mime_type === 'application/pdf') throw new UserError('The logo must be a photo or image (PNG, JPG or WebP), not a PDF.');
      await tx`UPDATE tenants SET logo_document_id = ${id} WHERE id = ${ctx.tenantId}`;
    });
    revalidatePath('/settings');
    return { ok: 'Logo saved. It now shows on every printed document.' };
  });
}

/** Lock date: nothing dated on or before it can be added or reversed (enforced by the database, migration 0017). Empty = no lock. */
export async function saveLockDateAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('settings.manage');
    const v = String(fd.get('lock_date') ?? '').trim();
    if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new UserError('Enter a date.');
    if (v && v > istToday()) throw new UserError('The lock date cannot be in the future.');
    await withTenant(ctx, (tx) => tx`UPDATE tenants SET lock_date = ${v || null} WHERE id = ${ctx.tenantId}`);
    revalidatePath('/settings');
    return { ok: v ? 'Lock date saved.' : 'Lock removed.' };
  });
}
