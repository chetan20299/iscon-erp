// Razorpay Subscriptions over plain fetch (no SDK). Keys come from the environment only.
// Without RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET the app runs in manual mode: invoices are paid offline
// (UPI / bank transfer) and a platform admin marks them paid.
import { createHmac, timingSafeEqual } from 'node:crypto';

const API = 'https://api.razorpay.com/v1';

export const razorpayConfigured = () => !!(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);

/** Constant-time check of X-Razorpay-Signature (hex HMAC-SHA256 of the raw body). */
export function verifySignature(rawBody: string, signature: string | null, secret: string | undefined): boolean {
  if (!secret || !signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const want = createHmac('sha256', secret).update(rawBody).digest();
  const got = Buffer.from(signature, 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}

async function call<T>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<T> {
  const auth = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64');
  const res = await fetch(API + path, {
    method,
    headers: { authorization: `Basic ${auth}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error('[razorpay]', method, path, res.status, json?.error?.description);
    throw new Error(`Razorpay ${res.status}: ${json?.error?.description ?? 'request failed'}`);
  }
  return json as T;
}

export type RzpSubscription = { id: string; status: string; short_url?: string; plan_id: string; current_start?: number | null; current_end?: number | null };

/** Creates a subscription; the customer pays on Razorpay's hosted page (short_url). */
export const createSubscription = (planId: string, cycle: 'monthly' | 'yearly', notes: Record<string, string>) =>
  call<RzpSubscription>('POST', '/subscriptions', {
    plan_id: planId, total_count: cycle === 'yearly' ? 10 : 120, customer_notify: 1, notes,
  });

/** Plan change on an existing subscription: now (upgrade) or at cycle end (downgrade / cycle change). */
export const changeSubscriptionPlan = (subId: string, planId: string, when: 'now' | 'cycle_end') =>
  call<RzpSubscription>('PATCH', `/subscriptions/${encodeURIComponent(subId)}`, { plan_id: planId, schedule_change_at: when, customer_notify: 1 });

export const cancelScheduledChanges = (subId: string) =>
  call<RzpSubscription>('POST', `/subscriptions/${encodeURIComponent(subId)}/cancel_scheduled_changes`);

/** Stops renewals: the subscription ends when the current cycle ends. */
export const cancelSubscription = (subId: string) =>
  call<RzpSubscription>('POST', `/subscriptions/${encodeURIComponent(subId)}/cancel`, { cancel_at_cycle_end: 1 });
