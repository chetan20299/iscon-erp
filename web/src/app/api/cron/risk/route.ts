// Daily risk checks for every business on a plan with fraud detection (Vercel Cron, or any scheduler with the secret).
// Safe to run many times a day: each alert is unique per rule + subject + period, so repeats create nothing.
import { timingSafeEqual } from 'node:crypto';
import { platformDb, withTenant } from '@/lib/db';
import { runRiskChecks } from '@/lib/risk';
import { istToday } from '@/lib/sales';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

function authorized(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return false; // not configured = closed
  const got = Buffer.from(req.headers.get('authorization') ?? '');
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function GET(req: Request) {
  if (!authorized(req)) return Response.json({ error: 'unauthorized' }, { status: 401 });
  const day = istToday();
  const tenants = await platformDb()<{ id: string }[]>`
    SELECT t.id FROM tenants t
    JOIN LATERAL (SELECT s.plan_id FROM subscriptions s WHERE s.tenant_id = t.id AND s.status IN ('trialing','active','past_due','grace')
                  ORDER BY s.created_at DESC LIMIT 1) s ON true
    JOIN subscription_plans p ON p.id = s.plan_id
    WHERE t.status = 'active' AND 'fraud_detection' = ANY(p.features)`;
  let created = 0, failed = 0;
  // One transaction per business, as a system job (no person): one failing business does not stop the rest.
  for (const t of tenants) {
    try {
      created += (await withTenant({ tenantId: t.id, userId: '' }, (tx) => runRiskChecks(tx, day))).created;
    } catch (e) {
      failed++;
      console.error('[cron/risk] failed for tenant', t.id, e);
    }
  }
  return Response.json({ status: failed ? 'partial' : 'ok', date: day, tenants: tenants.length, created, failed }, { status: failed ? 500 : 200 });
}
