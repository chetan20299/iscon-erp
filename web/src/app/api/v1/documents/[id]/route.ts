// Serves an uploaded file to a logged-in user of the same business who may see the record it belongs to.
import { z } from 'zod';
import { withTenant } from '@/lib/db';
import type { EntityType } from '@/lib/documents';
import { expenseScope } from '@/lib/expenses';
import { can, type Permission } from '@/lib/permissions';
import { outletVisible } from '@/lib/scope';
import { limited } from '@/lib/ratelimit';
import { getTenantContext } from '@/lib/session';

const VIEW: Record<EntityType, Permission> = {
  vendor: 'vendors.view', product: 'products.view', warehouse: 'inventory.move', outlet: 'outlets.view', tenant: 'settings.manage',
  purchase_invoice: 'payments.view', vendor_payment: 'payments.view', goods_receipt: 'purchase.receive',
  franchise_payment: 'orders.place', // or payments.record; plus the outlet in scope (below)
  expense: 'expenses.record', // or expenses.approve; plus the expense in scope (below)
  investigation: 'risk.view', // plus the investigation's outlet in scope (below)
};

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getTenantContext();
  if (!ctx) return new Response('Please log in.', { status: 401 });
  // Same account checks as requireTenant (which would redirect instead of answering).
  if (ctx.membershipStatus !== 'active' || ctx.tenant.status !== 'active' || ctx.user.mustChangePassword) return new Response('Not allowed', { status: 403 });
  const slow = await limited(`doc:user:${ctx.userId}`, 120, 60);
  if (slow) return slow;
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return new Response('Not found', { status: 404 });

  const file = await withTenant(ctx, async (tx) => {
    // RLS limits this to the user's own business.
    const [d] = await tx<{ entity_type: EntityType; entity_id: string; mime_type: string; file_name: string; content: Buffer }[]>`
      SELECT d.entity_type, d.entity_id, d.mime_type, d.file_name, b.content
      FROM documents d JOIN document_blobs b ON b.document_id = d.id WHERE d.id = ${id} AND d.status = 'active'`;
    if (!d) return null;
    if (d.entity_type === 'expense') {
      const allowed = can(ctx.permissions, 'expenses.record') || can(ctx.permissions, 'expenses.approve');
      const [e] = allowed ? await tx`SELECT 1 FROM expenses e WHERE e.id = ${d.entity_id} AND ${expenseScope(tx, ctx)}` : [];
      return e ? d : null;
    }
    if (d.entity_type === 'franchise_payment') {
      const [p] = await tx<{ outlet_id: string }[]>`SELECT outlet_id FROM franchise_payments WHERE id = ${d.entity_id}`;
      const allowed = can(ctx.permissions, 'orders.place') || can(ctx.permissions, 'payments.record');
      return allowed && p && (await outletVisible(tx, ctx, p.outlet_id)) ? d : null;
    }
    // The business logo is printed on every invoice and receipt, so every member may see it.
    if (d.entity_type === 'tenant' && (await tx`SELECT 1 FROM tenants WHERE logo_document_id = ${id}`).length) return d;
    if (!can(ctx.permissions, VIEW[d.entity_type])) return null;
    if (d.entity_type === 'outlet' && !(await outletVisible(tx, ctx, d.entity_id))) return null;
    if (d.entity_type === 'investigation') {
      const [v] = await tx<{ outlet_id: string | null }[]>`SELECT outlet_id FROM investigations WHERE id = ${d.entity_id}`;
      if (!v || (v.outlet_id && !(await outletVisible(tx, ctx, v.outlet_id)))) return null;
    }
    return d;
  });
  if (!file) return new Response('Not found', { status: 404 });

  return new Response(new Uint8Array(file.content), {
    headers: {
      'Content-Type': file.mime_type,
      'Content-Disposition': `inline; filename="${file.file_name.replace(/"/g, '')}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    },
  });
}
