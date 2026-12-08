// Razorpay webhook. Trust comes only from the HMAC signature (constant-time check) over the raw body.
// Each event is stored once per X-Razorpay-Event-Id, so retries and replays change nothing.
// 200 = handled (processed / ignored / duplicate); 500 = failed, Razorpay retries and the stored failure is re-run.
import { createHash } from 'node:crypto';
import { handleRazorpayEvent } from '@/lib/billing';
import { withPlatform } from '@/lib/db';
import { verifySignature } from '@/lib/razorpay';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) return Response.json({ error: 'payments_not_configured' }, { status: 503 });
  const raw = await req.text();
  if (raw.length > 1_000_000) return Response.json({ error: 'too_large' }, { status: 413 });
  if (!verifySignature(raw, req.headers.get('x-razorpay-signature'), secret)) {
    return Response.json({ error: 'invalid_signature' }, { status: 401 });
  }
  const eventId = req.headers.get('x-razorpay-event-id') || 'sha256:' + createHash('sha256').update(raw).digest('hex');
  try {
    const status = await withPlatform(null, (tx) => handleRazorpayEvent(tx, eventId, raw));
    return Response.json({ status }, { status: status === 'failed' ? 500 : 200 });
  } catch (e) {
    console.error('[billing webhook] error', e);
    return Response.json({ status: 'error' }, { status: 500 });
  }
}
