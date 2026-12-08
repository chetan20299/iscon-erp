// Fixed-window rate limits in Postgres (table rate_limits, one row per key). Works across every server
// instance with no extra service. Each hit is one upsert: a new window resets the counter in place.
import { appDb } from './db';

export type Limit = { ok: boolean; count: number; retryAfter: number };

/** Counts one hit for `key`; ok = false once more than `max` hits fall in the current `windowSec` window. */
export async function hit(key: string, max: number, windowSec: number): Promise<Limit> {
  const [r] = await appDb()<{ count: number; retry_after: number }[]>`
    WITH w AS (SELECT to_timestamp(floor(extract(epoch FROM now()) / ${windowSec}) * ${windowSec}) AS start)
    INSERT INTO rate_limits AS r (key, window_start, count)
    SELECT ${key.slice(0, 200)}, w.start, 1 FROM w
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN r.window_start = EXCLUDED.window_start THEN r.count + 1 ELSE 1 END,
      window_start = EXCLUDED.window_start
    RETURNING count, ceil(extract(epoch FROM window_start + make_interval(secs => ${windowSec}) - now()))::int AS retry_after`;
  return { ok: r.count <= max, count: r.count, retryAfter: Math.max(1, r.retry_after) };
}

/** Same as hit(), for route handlers: null when allowed, else a 429 response with Retry-After. */
export async function limited(key: string, max: number, windowSec: number): Promise<Response | null> {
  const r = await hit(key, max, windowSec);
  if (r.ok) return null;
  return Response.json({ error: 'rate_limited', retryAfter: r.retryAfter },
    { status: 429, headers: { 'Retry-After': String(r.retryAfter), 'Cache-Control': 'no-store' } });
}

/** "5 minutes" / "40 seconds" for messages shown to people. */
export const waitText = (sec: number) => (sec >= 90 ? `${Math.ceil(sec / 60)} minutes` : `${sec} seconds`);
