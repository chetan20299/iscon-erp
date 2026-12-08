// Phase 9: fixed-window rate limits in Postgres.
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { hit, limited, waitText } from '../src/lib/ratelimit';
import { closeAll, owner } from './helpers';

const keys: string[] = [];
const key = () => { const k = `test:${randomUUID()}`; keys.push(k); return k; };
afterAll(async () => {
  await owner`DELETE FROM rate_limits WHERE key = ANY(${keys})`; // test rows only (owner connection; the app has no DELETE)
  await closeAll();
});

describe('rate limits', () => {
  it('allows max hits per window, then refuses with a retry time inside the window', async () => {
    const k = key();
    for (let i = 1; i <= 3; i++) expect(await hit(k, 3, 60)).toMatchObject({ ok: true, count: i });
    const r = await hit(k, 3, 60);
    expect(r.ok).toBe(false);
    expect(r.retryAfter).toBeGreaterThan(0);
    expect(r.retryAfter).toBeLessThanOrEqual(60);
  });

  it('keys are independent', async () => {
    const a = key(), b = key();
    await hit(a, 1, 60);
    expect((await hit(a, 1, 60)).ok).toBe(false);
    expect((await hit(b, 1, 60)).ok).toBe(true);
  });

  it('a new window resets the counter in place (one row per key)', async () => {
    const k = key();
    await hit(k, 1, 60);
    await hit(k, 1, 60);
    await owner`UPDATE rate_limits SET window_start = window_start - interval '1 hour' WHERE key = ${k}`; // pretend time passed
    expect(await hit(k, 1, 60)).toMatchObject({ ok: true, count: 1 });
    expect(await owner`SELECT 1 FROM rate_limits WHERE key = ${k}`).toHaveLength(1);
  });

  it('counts concurrent hits exactly (no lost updates)', async () => {
    const k = key();
    const rs = await Promise.all(Array.from({ length: 20 }, () => hit(k, 10, 60)));
    expect(rs.filter((r) => r.ok)).toHaveLength(10);
    expect(Math.max(...rs.map((r) => r.count))).toBe(20);
  });

  it('route helper answers 429 with Retry-After', async () => {
    const k = key();
    expect(await limited(k, 1, 60)).toBeNull();
    const res = (await limited(k, 1, 60))!;
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(await res.json()).toMatchObject({ error: 'rate_limited' });
  });

  it('the app role cannot delete counters', async () => {
    const k = key();
    await hit(k, 1, 60);
    await expect(owner.begin(async (tx) => {
      await tx`SET LOCAL ROLE erp_app`;
      await tx`DELETE FROM rate_limits WHERE key = ${k}`;
    })).rejects.toThrow(/permission denied/);
  });

  it('wait text is readable', () => {
    expect(waitText(40)).toBe('40 seconds');
    expect(waitText(900)).toBe('15 minutes');
  });
});
