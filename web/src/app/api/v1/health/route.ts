// Liveness + database check for uptime monitors. Reveals nothing sensitive.
// 200 ok; 200 "degraded" when the database answers slowly (over 1 s); 503 when it does not answer.
import { dbLatencyMs as measure } from '@/lib/db';
import { logError } from '@/lib/log';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const dbLatencyMs = await measure();
    return Response.json({ status: dbLatencyMs > 1000 ? 'degraded' : 'ok', db: 'ok', dbLatencyMs, time: new Date().toISOString() },
      { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    await logError('health_db_failed', e, { requestId: req.headers.get('x-request-id') ?? undefined });
    return Response.json({ status: 'error', db: 'unreachable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
