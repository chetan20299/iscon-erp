// Daily subscription lifecycle (Vercel Cron, or any scheduler sending the secret): trial / period end → grace →
// read-only, scheduled downgrades, reminders and manual-mode renewal invoices. Safe to run many times a day.
import { timingSafeEqual } from 'node:crypto';
import { runLifecycle } from '@/lib/billing';
import { withPlatform } from '@/lib/db';

export const dynamic = 'force-dynamic';

function authorized(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return false; // not configured = closed
  const got = Buffer.from(req.headers.get('authorization') ?? '');
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function GET(req: Request) {
  if (!authorized(req)) return Response.json({ error: 'unauthorized' }, { status: 401 });
  try {
    // ponytail: one transaction for every business; split per tenant if one bad row should not hold up the rest.
    const r = await withPlatform(null, (tx) => runLifecycle(tx, new Date()));
    return Response.json({ status: 'ok', ...r });
  } catch (e) {
    console.error('[cron/billing] failed', e);
    return Response.json({ status: 'error' }, { status: 500 });
  }
}
