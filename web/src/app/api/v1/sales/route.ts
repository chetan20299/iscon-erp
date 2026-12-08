// POS integration: a billing machine posts each bill (or a day's totals) with a business API key.
// Bearer key → SHA-256 lookup; the business must be active and on a plan with API access; the key's creator
// must still be an active member. The bill number is the external reference: a retry never posts twice.
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { platformDb, withTenant } from '@/lib/db';
import { DATE_LOCKED_MESSAGE, UserError, isDateLocked, isUniqueViolation } from '@/lib/errors';
import { logError } from '@/lib/log';
import { limited } from '@/lib/ratelimit';
import { postSale } from '@/lib/sales';

const body = z.object({
  outlet: z.string().trim().min(1).max(20),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  bill: z.string().trim().min(1).max(120),
  items: z.array(z.object({ sku: z.string().trim().min(1).max(40), qty: z.number().positive().max(1e6), rate: z.number().min(0).max(1e6).optional() })).min(1).max(300),
  discount: z.number().min(0).max(1e8).optional(),
  payments: z.object({ cash: z.number().min(0), upi: z.number().min(0), card: z.number().min(0), other: z.number().min(0) }).partial().optional(),
  notes: z.string().max(1000).optional(),
});
const fail = (status: number, error: string, detail?: string) => Response.json({ error, ...(detail ? { detail } : {}) }, { status });

// Rate limits: 600 calls a minute per network (stops key guessing), 120 a minute per key (a busy outlet bills ~1 a minute).
export async function POST(req: Request) {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0].trim() || req.headers.get('x-real-ip') || 'unknown';
  const ipLimit = await limited(`pos:ip:${ip}`, 600, 60);
  if (ipLimit) return ipLimit;
  const key = /^Bearer (isk_[a-z0-9]{8}_[A-Za-z0-9_-]{32})$/.exec(req.headers.get('authorization') ?? '')?.[1];
  if (!key) return fail(401, 'invalid_key');
  const hash = createHash('sha256').update(key).digest('hex');
  const [k] = await platformDb()<{ id: string; tenant_id: string; created_by: string; outlet_ids: string[]; ok: boolean; api: boolean }[]>`
    SELECT k.id, k.tenant_id, k.created_by, k.outlet_ids,
           (t.status = 'active' AND EXISTS (SELECT 1 FROM memberships m WHERE m.tenant_id = k.tenant_id AND m.user_id = k.created_by AND m.status = 'active')) AS ok,
           coalesce((SELECT 'api_access' = ANY(p.features) FROM subscriptions s JOIN subscription_plans p ON p.id = s.plan_id
                     WHERE s.tenant_id = k.tenant_id AND s.status IN ('trialing','active','past_due','grace') ORDER BY s.created_at DESC LIMIT 1), false) AS api
    FROM api_keys k JOIN tenants t ON t.id = k.tenant_id WHERE k.key_hash = ${hash} AND k.revoked_at IS NULL`;
  if (!k) return fail(401, 'invalid_key');
  const keyLimit = await limited(`pos:key:${k.id}`, 120, 60);
  if (keyLimit) return keyLimit;
  if (!k.ok) return fail(403, 'business_inactive');
  if (!k.api) return fail(403, 'plan_has_no_api_access');

  let input: z.infer<typeof body>;
  try { input = body.parse(await req.json()); } catch (e) {
    return fail(422, 'invalid_body', e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') : 'Body must be JSON.');
  }
  try {
    const r = await withTenant({ tenantId: k.tenant_id, userId: k.created_by }, async (tx) => {
      const [o] = await tx<{ id: string }[]>`SELECT id FROM outlets WHERE code = ${input.outlet.toUpperCase()} AND status = 'active'`;
      if (!o || (k.outlet_ids.length && !k.outlet_ids.includes(o.id))) throw new UserError(`Outlet ${input.outlet} is not allowed for this key.`);
      const skus = await tx<{ id: string; sku: string }[]>`SELECT id, sku FROM products WHERE sku = ANY(${input.items.map((i) => i.sku.toUpperCase())}::text[])`;
      const lines = input.items.map((i) => {
        const p = skus.find((s) => s.sku === i.sku.toUpperCase());
        if (!p) throw new UserError(`Unknown SKU ${i.sku}.`);
        return { productId: p.id, qty: i.qty, rate: i.rate };
      });
      return postSale(tx, { tenantId: k.tenant_id, userId: k.created_by }, {
        key: randomUUID(), outletId: o.id, businessDate: input.date, source: 'pos', externalRef: input.bill, lines,
        discount: input.discount, pay: input.payments, notes: input.notes });
    });
    await platformDb()`UPDATE api_keys SET last_used_at = now() WHERE id = ${k.id}`;
    return Response.json({ id: r.id, number: r.number, duplicate: r.duplicate, itemsWithoutRecipe: r.noRecipe }, { status: r.duplicate ? 200 : 201 });
  } catch (e) {
    if (e instanceof UserError) return fail(422, 'rejected', e.message);
    if (isDateLocked(e)) return fail(422, 'date_locked', DATE_LOCKED_MESSAGE);
    if (isUniqueViolation(e, 'sales_entries_external_ref')) { // the same bill sent twice at the same moment
      const [x] = await platformDb()`SELECT e.id, e.number FROM sales_entries e JOIN outlets o ON o.id = e.outlet_id
        WHERE e.tenant_id = ${k.tenant_id} AND o.code = ${input.outlet.toUpperCase()} AND e.source = 'pos' AND e.external_ref = ${input.bill}`;
      if (x) return Response.json({ id: x.id, number: x.number, duplicate: true, itemsWithoutRecipe: [] });
    }
    await logError('pos_sale_failed', e, { requestId: req.headers.get('x-request-id') ?? undefined, tenantId: k.tenant_id });
    return fail(500, 'server_error');
  }
}
