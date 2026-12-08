// Phase 8 billing: webhook signature + replay, lifecycle with fixed dates, plan limits, downgrade block, isolation.
// Everything runs in transactions that are rolled back. Razorpay keys are removed, so no network call is made.
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addDays, choosePlan, handleRazorpayEvent, limitViolations, markInvoicePaid, nextStep, reminderDays, requestCancel, runLifecycle, undoCancel, usageOf,
} from '../src/lib/billing';
import { withPlatform, withTenant, type Tx } from '../src/lib/db';
import { UserError } from '../src/lib/errors';
import { withinLimit } from '../src/lib/plans';
import { verifySignature } from '../src/lib/razorpay';
import { closeAll, demoIds, owner } from './helpers';

let ids: Awaited<ReturnType<typeof demoIds>>;
const plan: Record<string, string> = {};
beforeAll(async () => {
  delete process.env.RAZORPAY_KEY_ID; delete process.env.RAZORPAY_KEY_SECRET;
  ids = await demoIds();
  for (const p of await owner`SELECT id, code FROM subscription_plans`) plan[p.code] = p.id;
});
afterAll(closeAll);

const ROLLBACK = new Error('rollback');
const inPlatform = (fn: (tx: Tx) => Promise<unknown>) =>
  withPlatform(null, async (tx) => { await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
const sub = async (tx: Tx, tenantId: string) => (await tx`
  SELECT s.*, p.code FROM subscriptions s JOIN subscription_plans p ON p.id = s.plan_id
  WHERE s.tenant_id = ${tenantId} AND s.status IN ('trialing','active','past_due','grace','suspended')`)[0];
const D = (s: string) => new Date(s);

describe('Razorpay webhook signature', () => {
  const secret = 'whsec_test_1234567890';
  const body = JSON.stringify({ event: 'subscription.charged', payload: {} });
  const sig = createHmac('sha256', secret).update(body).digest('hex');

  it('accepts the right signature and rejects wrong, tampered, malformed or missing ones', () => {
    expect(verifySignature(body, sig, secret)).toBe(true);
    expect(verifySignature(body, sig.toUpperCase(), secret)).toBe(true); // hex is case-insensitive
    expect(verifySignature(body + ' ', sig, secret)).toBe(false);
    expect(verifySignature(body, sig, 'other-secret')).toBe(false);
    expect(verifySignature(body, sig.slice(0, 63) + (sig[63] === '0' ? '1' : '0'), secret)).toBe(false);
    expect(verifySignature(body, 'not-hex', secret)).toBe(false);
    expect(verifySignature(body, null, secret)).toBe(false);
    expect(verifySignature(body, sig, undefined)).toBe(false); // not configured = closed
  });
});

describe('Razorpay webhook processing', () => {
  const charged = (paymentId: string, start: Date, end: Date) => JSON.stringify({
    event: 'subscription.charged',
    payload: {
      subscription: { entity: { id: 'sub_TESTchai01', current_start: start.getTime() / 1000, current_end: end.getTime() / 1000 } },
      payment: { entity: { id: paymentId, amount: 149900 } },
    },
  });

  it('pays the open invoice, activates the plan with Razorpay dates, and a replay changes nothing', async () => {
    await inPlatform(async (tx) => {
      const s = await sub(tx, ids.chai.tenantId);
      await tx`INSERT INTO billing_invoices (tenant_id, subscription_id, plan_id, billing_cycle, kind, amount, razorpay_subscription_id)
               VALUES (${ids.chai.tenantId}, ${s.id}, ${plan.starter}, 'monthly', 'subscription', 1499, 'sub_TESTchai01')`;
      const start = D('2026-12-06T00:00:00Z'), end = D('2027-01-06T00:00:00Z');
      expect(await handleRazorpayEvent(tx, 'evt_test_1', charged('pay_TEST000001', start, end), start)).toBe('processed');
      const after = await sub(tx, ids.chai.tenantId);
      expect(after).toMatchObject({ status: 'active', code: 'starter', price: '1499.00', razorpay_subscription_id: 'sub_TESTchai01' });
      expect(after.current_period_end.toISOString()).toBe(end.toISOString());
      // Replay of the same event id: stored once, nothing applied twice.
      expect(await handleRazorpayEvent(tx, 'evt_test_1', charged('pay_TEST000001', start, end), start)).toBe('duplicate');
      const pays = await tx`SELECT amount::float, status FROM billing_payments WHERE tenant_id = ${ids.chai.tenantId}`;
      expect(pays).toEqual([{ amount: 1499, status: 'captured' }]);
      const [inv] = await tx`SELECT status FROM billing_invoices WHERE razorpay_subscription_id = 'sub_TESTchai01'`;
      expect(inv.status).toBe('paid');
      const [ev] = await tx`SELECT count(*)::int AS n, max(status) AS status, max(tenant_id::text) AS t FROM billing_events WHERE event_id = 'evt_test_1'`;
      expect(ev).toEqual({ n: 1, status: 'processed', t: ids.chai.tenantId });
    });
  });

  it('payment failed → past due; halted → grace; an unknown subscription is ignored', async () => {
    await inPlatform(async (tx) => {
      await tx`UPDATE subscriptions SET status = 'active', price = 1499, razorpay_subscription_id = 'sub_TESTchai01'
               WHERE tenant_id = ${ids.chai.tenantId} AND status = 'trialing'`;
      const failed = JSON.stringify({ event: 'payment.failed', payload: { payment: { entity: { id: 'pay_TESTfail01', amount: 149900, subscription_id: 'sub_TESTchai01', error_description: 'Card declined' } } } });
      expect(await handleRazorpayEvent(tx, 'evt_test_2', failed)).toBe('processed');
      expect((await sub(tx, ids.chai.tenantId)).status).toBe('past_due');
      const halted = JSON.stringify({ event: 'subscription.halted', payload: { subscription: { entity: { id: 'sub_TESTchai01' } } } });
      expect(await handleRazorpayEvent(tx, 'evt_test_3', halted)).toBe('processed');
      const s = await sub(tx, ids.chai.tenantId);
      expect(s.status).toBe('grace');
      expect(s.grace_ends_at).toBeTruthy();
      const unknown = JSON.stringify({ event: 'subscription.charged', payload: { subscription: { entity: { id: 'sub_TESTnobody9' } } } });
      expect(await handleRazorpayEvent(tx, 'evt_test_4', unknown)).toBe('ignored');
    });
  });
});

describe('lifecycle with fixed dates', () => {
  const base = { status: 'trialing', trial_ends_at: D('2026-12-20T00:00:00Z'), current_period_end: D('2026-12-20T00:00:00Z'),
    grace_ends_at: null, pending_plan_id: null, pending_change_at: null };

  it('trial → grace (N days) → suspended; unpaid period → grace; scheduled downgrade first', () => {
    expect(nextStep(base, D('2026-12-19T23:59:59Z'), 7)).toBeNull();
    expect(nextStep(base, D('2026-12-20T00:00:00Z'), 7)).toEqual({ to: 'grace', graceEndsAt: D('2026-12-27T00:00:00Z'), reason: 'Free trial ended' });
    const grace = { ...base, status: 'grace', grace_ends_at: D('2026-12-27T00:00:00Z') };
    expect(nextStep(grace, D('2026-12-26T00:00:00Z'), 7)).toBeNull();
    expect(nextStep(grace, D('2026-12-27T00:00:00Z'), 7)).toMatchObject({ to: 'suspended' });
    expect(nextStep({ ...grace, status: 'suspended' }, D('2027-06-01T00:00:00Z'), 7)).toBeNull(); // stays read-only, never deleted
    const active = { ...base, status: 'active', trial_ends_at: null };
    expect(nextStep(active, D('2026-12-21T00:00:00Z'), 3)).toMatchObject({ to: 'grace', graceEndsAt: D('2026-12-23T00:00:00Z'), reason: 'Renewal not paid' });
    expect(nextStep({ ...active, pending_plan_id: 'x', pending_change_at: D('2026-12-20T00:00:00Z') }, D('2026-12-20T00:00:00Z'), 7)).toEqual({ to: 'downgrade' });
  });

  it('reminders 7, 3 and 1 days before the end', () => {
    const end = D('2026-12-20T00:00:00Z');
    expect(reminderDays(end, D('2026-12-13T00:00:00Z'))).toBe(7);
    expect(reminderDays(end, D('2026-12-17T01:00:00Z'))).toBe(3);
    expect(reminderDays(end, D('2026-12-19T12:00:00Z'))).toBe(1);
    expect(reminderDays(end, D('2026-12-15T00:00:00Z'))).toBeNull();
    expect(reminderDays(end, D('2026-12-21T00:00:00Z'))).toBeNull();
  });

  it('the daily job moves a real trial to grace then read-only, notifies once, and deletes nothing', async () => {
    await inPlatform(async (tx) => {
      const t = ids.chai.tenantId;
      const end = D('2026-12-20T00:00:00Z');
      await tx`UPDATE subscriptions SET trial_ends_at = ${end}, current_period_end = ${end} WHERE tenant_id = ${t} AND status = 'trialing'`;
      const outlets = (await tx`SELECT count(*)::int AS n FROM outlets WHERE tenant_id = ${t}`)[0].n;

      expect((await runLifecycle(tx, D('2026-12-17T01:00:00Z'), t)).reminders).toBe(1);
      expect((await runLifecycle(tx, D('2026-12-17T02:00:00Z'), t)).reminders).toBe(0); // dedupe

      await runLifecycle(tx, D('2026-12-20T01:00:00Z'), t);
      expect(await sub(tx, t)).toMatchObject({ status: 'grace', grace_ends_at: addDays(end, 7) });
      await runLifecycle(tx, D('2026-12-28T00:00:00Z'), t);
      expect((await sub(tx, t)).status).toBe('suspended');
      const kinds = (await tx`SELECT kind FROM notifications WHERE tenant_id = ${t} AND kind LIKE 'billing_%' ORDER BY created_at`).map((r) => r.kind);
      expect(kinds).toEqual(expect.arrayContaining(['billing_reminder_trialing', 'billing_grace', 'billing_suspended']));
      expect((await tx`SELECT count(*)::int AS n FROM outlets WHERE tenant_id = ${t}`)[0].n).toBe(outlets);
      // Skipped days catch up in one run: a trial long gone goes straight through grace to read-only.
      await tx`UPDATE subscriptions SET status = 'trialing', grace_ends_at = NULL WHERE tenant_id = ${t} AND status = 'suspended'`;
      await runLifecycle(tx, D('2027-03-01T00:00:00Z'), t);
      expect((await sub(tx, t)).status).toBe('suspended');
    });
  });
});

describe('plans, limits and plan changes', () => {
  it('limit helpers: null = unlimited, at the limit blocks the next one', () => {
    expect(withinLimit({ max_outlets: 2 }, 'max_outlets', 1)).toBe(true);
    expect(withinLimit({ max_outlets: 2 }, 'max_outlets', 2)).toBe(false);
    expect(withinLimit({ max_outlets: null }, 'max_outlets', 9999)).toBe(true);
    expect(limitViolations({ max_outlets: 5, max_users: null }, { max_outlets: 12, max_users: 500 })).toEqual(['12 active outlets (the plan allows 5)']);
  });

  it('trial → choose a plan: invoice only (plan unchanged) until an admin marks it paid', async () => {
    await inPlatform(async (tx) => {
      const r = await choosePlan(tx, ids.chai, plan.starter, 'monthly', D('2026-12-06T00:00:00Z'));
      expect(r).toMatchObject({ kind: 'invoice', amount: 1499 });
      expect((await sub(tx, ids.chai.tenantId)).code).toBe('free_trial'); // the browser cannot activate a plan
      const [inv] = await tx`SELECT id FROM billing_invoices WHERE tenant_id = ${ids.chai.tenantId} AND status = 'due'`;
      const [admin] = await tx`SELECT id FROM users WHERE is_platform_admin LIMIT 1`;
      await markInvoicePaid(tx, admin.id, inv.id, 'UTR123456', null, D('2026-12-06T00:00:00Z'));
      const s = await sub(tx, ids.chai.tenantId);
      expect(s).toMatchObject({ status: 'active', code: 'starter', price: '1499.00' });
      expect(s.current_period_end.toISOString()).toBe('2027-01-06T00:00:00.000Z');
      await expect(markInvoicePaid(tx, admin.id, inv.id, 'UTR123456', null)).rejects.toThrow(/already paid/);

      // Manual mode: an upgrade waits for its prorated invoice (half the month left); the current plan stays until it is paid.
      const up = await choosePlan(tx, ids.chai, plan.growth, 'monthly', D('2026-12-21T12:00:00Z'));
      expect(up).toMatchObject({ kind: 'upgrade_pending', plan: 'Growth', due: 1250 }); // (3999 − 1499) × 15.5 / 31
      expect((await sub(tx, ids.chai.tenantId))).toMatchObject({ code: 'starter', price: '1499.00' });
      // Asking again replaces the unpaid upgrade invoice (one open upgrade at a time).
      await choosePlan(tx, ids.chai, plan.growth, 'monthly', D('2026-12-21T12:00:00Z'));
      const ups = await tx`SELECT id, status FROM billing_invoices WHERE tenant_id = ${ids.chai.tenantId} AND kind = 'upgrade' ORDER BY created_at, number`;
      expect(ups.map((u) => u.status)).toEqual(['void', 'due']);
      await markInvoicePaid(tx, admin.id, ups[1].id, 'UTR999', null, D('2026-12-22T00:00:00Z'));
      const upgraded = await sub(tx, ids.chai.tenantId);
      expect(upgraded).toMatchObject({ code: 'growth', price: '3999.00' });
      expect(upgraded.current_period_end.toISOString()).toBe('2027-01-06T00:00:00.000Z'); // the period is unchanged
      const evts = (await tx`SELECT event_type FROM billing_events WHERE tenant_id = ${ids.chai.tenantId}`).map((e) => e.event_type);
      expect(evts).toEqual(expect.arrayContaining(['plan.upgrade_requested', 'invoice.marked_paid']));

      // Downgrade waits for the period end, then the daily job applies it.
      const down = await choosePlan(tx, ids.chai, plan.starter, 'monthly', D('2026-12-22T00:00:00Z'));
      expect(down).toMatchObject({ kind: 'scheduled' });
      expect((await sub(tx, ids.chai.tenantId)).code).toBe('growth');
      await runLifecycle(tx, D('2027-01-06T00:00:01Z'), ids.chai.tenantId);
      expect((await sub(tx, ids.chai.tenantId)).code).toBe('starter');
    });
  });

  it('a downgrade is refused while usage is above the new limits, with a clear message', async () => {
    await inPlatform(async (tx) => {
      const usage = await usageOf(tx, ids.iscon.tenantId);
      expect(usage.max_outlets).toBeGreaterThan(5);
      const err = await choosePlan(tx, ids.iscon, plan.starter, 'monthly').catch((e) => e);
      expect(err).toBeInstanceOf(UserError);
      expect(err.message).toMatch(/cannot move to Starter.*active outlets \(the plan allows 5\)/);
      expect((await sub(tx, ids.iscon.tenantId)).pending_plan_id).toBeNull();
      // Usage that grew after a downgrade was scheduled: the job keeps the current plan and says why.
      const s = await sub(tx, ids.iscon.tenantId);
      await tx`UPDATE subscriptions SET pending_plan_id = ${plan.starter}, pending_billing_cycle = 'monthly', pending_change_at = ${D('2026-12-01T00:00:00Z')}
               WHERE id = ${s.id}`;
      await runLifecycle(tx, D('2026-12-06T00:00:00Z'), ids.iscon.tenantId);
      const after = await sub(tx, ids.iscon.tenantId);
      expect(after).toMatchObject({ code: s.code, pending_plan_id: null });
      const [n] = await tx`SELECT title FROM notifications WHERE tenant_id = ${ids.iscon.tenantId} AND kind = 'billing_change_blocked'`;
      expect(n.title).toMatch(/not applied/);
    });
  });
});

describe('cancel plan (tenant side)', () => {
  it('runs to the trial end, can be undone before, then read-only with all data kept', async () => {
    await inPlatform(async (tx) => {
      const t = ids.chai.tenantId, end = D('2026-12-20T00:00:00Z');
      await tx`UPDATE subscriptions SET trial_ends_at = ${end}, current_period_end = ${end} WHERE tenant_id = ${t} AND status = 'trialing'`;
      await choosePlan(tx, ids.chai, plan.starter, 'monthly', D('2026-12-06T00:00:00Z')); // an open purchase invoice
      const r = await requestCancel(tx, ids.chai, D('2026-12-10T00:00:00Z'));
      expect(r.endsAt.toISOString()).toBe(end.toISOString());
      expect((await sub(tx, t)).cancel_requested_at).toBeTruthy();
      expect((await tx`SELECT status FROM billing_invoices WHERE tenant_id = ${t}`).map((i) => i.status)).toEqual(['void']);
      await expect(requestCancel(tx, ids.chai)).rejects.toThrow(/already set to end/);
      await expect(choosePlan(tx, ids.chai, plan.starter, 'monthly')).rejects.toThrow(/Keep my plan/);

      await undoCancel(tx, ids.chai);
      expect((await sub(tx, t)).cancel_requested_at).toBeNull();
      await expect(undoCancel(tx, ids.chai)).rejects.toThrow(/not set to end/);

      await requestCancel(tx, ids.chai, D('2026-12-11T00:00:00Z'));
      const outlets = (await tx`SELECT count(*)::int AS n FROM outlets WHERE tenant_id = ${t}`)[0].n;
      await runLifecycle(tx, D('2026-12-19T00:00:00Z'), t);
      expect((await sub(tx, t)).status).toBe('trialing');
      await runLifecycle(tx, D('2026-12-20T01:00:00Z'), t);
      const after = await sub(tx, t);
      expect(after).toMatchObject({ status: 'suspended', status_reason: 'Plan cancelled by the business', cancel_requested_at: null });
      expect(after.cancelled_at).toBeTruthy();
      expect((await tx`SELECT count(*)::int AS n FROM outlets WHERE tenant_id = ${t}`)[0].n).toBe(outlets);
      const evts = (await tx`SELECT event_type FROM billing_events WHERE tenant_id = ${t}`).map((e) => e.event_type);
      expect(evts).toEqual(expect.arrayContaining(['plan.cancel_requested', 'plan.cancel_undone', 'subscription.cancelled']));
      expect(await tx`SELECT 1 FROM notifications WHERE tenant_id = ${t} AND kind = 'billing_cancelled'`).toHaveLength(1);
      await expect(undoCancel(tx, ids.chai)).rejects.toThrow(/not set to end/); // too late: choose a plan again instead
    });
  });

  it('a paid plan ends at its period end: no renewal invoice, and the cancel step comes before grace', async () => {
    await inPlatform(async (tx) => {
      const t = ids.chai.tenantId, end = D('2027-01-06T00:00:00Z');
      await tx`UPDATE subscriptions SET status = 'active', plan_id = ${plan.starter}, price = 1499, trial_ends_at = NULL,
               current_period_start = ${D('2026-12-06T00:00:00Z')}, current_period_end = ${end} WHERE tenant_id = ${t} AND status = 'trialing'`;
      await requestCancel(tx, ids.chai, D('2026-12-20T00:00:00Z'));
      expect((await runLifecycle(tx, D('2027-01-02T00:00:00Z'), t)).invoices).toBe(0);
      expect(nextStep({ status: 'active', trial_ends_at: null, current_period_end: end, grace_ends_at: null, pending_plan_id: null,
        pending_change_at: null, cancel_requested_at: D('2026-12-20T00:00:00Z') }, D('2027-01-07T00:00:00Z'))).toEqual({ to: 'cancelled' });
      await runLifecycle(tx, D('2027-01-07T00:00:00Z'), t);
      expect((await sub(tx, t)).status).toBe('suspended');
    });
  });

  it('a business in grace or read-only cannot cancel (nothing is running)', async () => {
    await inPlatform(async (tx) => {
      await tx`UPDATE subscriptions SET status = 'grace', grace_ends_at = now() + interval '3 days' WHERE tenant_id = ${ids.chai.tenantId} AND status = 'trialing'`;
      await expect(requestCancel(tx, ids.chai)).rejects.toThrow(/Only a running plan/);
    });
  });
});

describe('billing isolation', () => {
  it('a business sees only its own invoices and payments, and the app role cannot write billing', async () => {
    await owner.begin(async (tx) => {
      const [s] = await tx`SELECT id FROM subscriptions WHERE tenant_id = ${ids.iscon.tenantId} AND status IN ('active','trialing')`;
      const [inv] = await tx`INSERT INTO billing_invoices (tenant_id, subscription_id, plan_id, billing_cycle, kind, amount)
                             VALUES (${ids.iscon.tenantId}, ${s.id}, ${plan.professional}, 'monthly', 'subscription', 8999) RETURNING id`;
      await tx`SET LOCAL ROLE erp_app`;
      await tx`SELECT set_config('app.tenant_id', ${ids.chai.tenantId}, true)`;
      expect(await tx`SELECT id FROM billing_invoices WHERE id = ${inv.id}`).toHaveLength(0);
      await tx`SELECT set_config('app.tenant_id', ${ids.iscon.tenantId}, true)`;
      expect(await tx`SELECT id FROM billing_invoices WHERE id = ${inv.id}`).toHaveLength(1);
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });

    await expect(withTenant(ids.iscon, (tx) => tx`UPDATE billing_invoices SET status = 'paid', paid_at = now()`)).rejects.toThrow(/permission denied/);
    await expect(withTenant(ids.iscon, (tx) => tx`INSERT INTO billing_payments (tenant_id, amount, method, status)
      VALUES (current_tenant_id(), 1, 'manual', 'captured')`)).rejects.toThrow(/permission denied/);
    await expect(withTenant(ids.iscon, (tx) => tx`SELECT * FROM billing_events`)).rejects.toThrow(/permission denied/);
    await expect(withTenant(ids.iscon, (tx) => tx`UPDATE subscriptions SET status = 'active'`)).rejects.toThrow(/permission denied/);
  });

  it("a webhook for one business never touches another's subscription", async () => {
    await inPlatform(async (tx) => {
      const before = await sub(tx, ids.iscon.tenantId);
      await tx`UPDATE subscriptions SET status = 'active', price = 1499, razorpay_subscription_id = 'sub_TESTchai01'
               WHERE tenant_id = ${ids.chai.tenantId} AND status = 'trialing'`;
      const halted = JSON.stringify({ event: 'subscription.halted', payload: { subscription: { entity: { id: 'sub_TESTchai01' } } } });
      await handleRazorpayEvent(tx, 'evt_test_iso', halted);
      expect((await sub(tx, ids.chai.tenantId)).status).toBe('grace');
      expect((await sub(tx, ids.iscon.tenantId)).status).toBe(before.status);
    });
  });
});
