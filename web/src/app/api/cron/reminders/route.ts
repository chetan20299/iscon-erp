// Daily payment reminders for every business (Vercel Cron, or any scheduler with the secret).
// Safe to run many times a day: each reminder has a dedupe key, so repeats create nothing.
// Also prunes the server error log (rows older than 90 days).
import { timingSafeEqual } from 'node:crypto';
import { platformDb } from '@/lib/db';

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
    // Indian business day, not the server's UTC day.
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const [{ n }] = await platformDb()<{ n: number }[]>`SELECT generate_payment_reminders(${today}::date) AS n`;
    // Monthly rent / salary templates → pending expenses (once per template per month).
    const [{ e }] = await platformDb()<{ e: number }[]>`SELECT generate_recurring_expenses(${today}::date) AS e`;
    // Server error log older than 90 days (migration 0020; touches error_logs only).
    const [{ p }] = await platformDb()<{ p: number }[]>`SELECT prune_error_logs() AS p`;
    return Response.json({ status: 'ok', date: today, created: n, recurringExpenses: e, errorLogsPruned: p });
  } catch (e) {
    console.error('[cron/reminders] failed', e);
    return Response.json({ status: 'error' }, { status: 500 });
  }
}
