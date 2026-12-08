// SaaS billing: plan usage and limits, the subscription lifecycle (trial → grace → suspended), plan changes,
// paying invoices and Razorpay webhook processing. Every write here runs in a platform transaction (erp_platform),
// after the caller has checked billing.manage / is_platform_admin, or after the webhook signature was verified.
// The payment state only ever comes from a verified webhook or a platform admin — never from the browser.
import { randomUUID } from 'node:crypto';
import type postgres from 'postgres';
import type { Tx } from './db.ts';
import { UserError } from './errors.ts';
import { LIMITS, type LimitKey, type Limits } from './plans.ts';
import { changeSubscriptionPlan, cancelScheduledChanges, cancelSubscription, createSubscription, razorpayConfigured } from './razorpay.ts';

export const CURRENT = ['trialing', 'active', 'past_due', 'grace', 'suspended'] as const;
export const GRACE_DAYS = Math.max(0, Math.min(60, Number(process.env.BILLING_GRACE_DAYS ?? 7) || 7));
const REMINDER_DAYS = [7, 3, 1];
/** Limits that block a downgrade (things that exist now). Transactions and storage are shown, not enforced. */
export const HARD_LIMITS: LimitKey[] = ['max_brands', 'max_outlets', 'max_warehouses', 'max_users'];
export type Cycle = 'monthly' | 'yearly';

const DAY = 86_400_000;
export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY);
export function addCycle(d: Date, cycle: Cycle) {
  const r = new Date(d);
  r.setUTCMonth(r.getUTCMonth() + (cycle === 'yearly' ? 12 : 1));
  return r;
}
export const istDate = (d: Date) =>
  new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' }).format(d);
const round2 = (n: number) => Math.round(n * 100) / 100;

type Plan = { id: string; name: string; price_monthly: string; price_yearly: string; limits: Limits; razorpay_plan_monthly: string | null; razorpay_plan_yearly: string | null };
export const planPrice = (p: Pick<Plan, 'price_monthly' | 'price_yearly'>, c: Cycle) => Number(c === 'yearly' ? p.price_yearly : p.price_monthly);
const monthlyValue = (p: Pick<Plan, 'price_monthly' | 'price_yearly'>) => Number(p.price_monthly) || Number(p.price_yearly) / 12;

// ---------- usage & limits ----------
export type Usage = Record<LimitKey, number>;

/** Current usage of one business. Explicit tenant filter, so it works for the tenant and the platform role. */
export async function usageOf(tx: Tx, tenantId: string): Promise<Usage> {
  const [u] = await tx<Usage[]>`
    SELECT (SELECT count(*)::int FROM brands WHERE tenant_id = ${tenantId} AND status = 'active') AS max_brands,
           (SELECT count(*)::int FROM outlets WHERE tenant_id = ${tenantId} AND status = 'active') AS max_outlets,
           (SELECT count(*)::int FROM warehouses WHERE tenant_id = ${tenantId} AND status = 'active') AS max_warehouses,
           (SELECT count(*)::int FROM memberships WHERE tenant_id = ${tenantId} AND status = 'active') AS max_users,
           (SELECT count(*)::int FROM sales_entries WHERE tenant_id = ${tenantId}
              AND created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata') AS max_monthly_transactions,
           (SELECT round(coalesce(sum(size_bytes), 0) / 1048576.0, 1)::float FROM documents WHERE tenant_id = ${tenantId}) AS max_storage_mb`;
  return u;
}

/** Plain-English reasons why `usage` does not fit `limits` (empty = fits). */
export function limitViolations(limits: Limits, usage: Partial<Usage>, keys: LimitKey[] = HARD_LIMITS): string[] {
  return keys.flatMap((k) => {
    const max = limits[k];
    const used = usage[k] ?? 0;
    return max === null || max === undefined || used <= max ? [] : [`${used} active ${LIMITS[k].toLowerCase()} (the plan allows ${max})`];
  });
}

// ---------- lifecycle ----------
export type SubRow = {
  id: string; tenant_id: string; plan_id: string; status: string; billing_cycle: Cycle; price: string;
  trial_ends_at: Date | null; current_period_start: Date; current_period_end: Date; grace_ends_at: Date | null;
  pending_plan_id: string | null; pending_billing_cycle: Cycle | null; pending_change_at: Date | null; razorpay_subscription_id: string | null;
  cancel_requested_at: Date | null;
};
export type Step = { to: 'cancelled' } | { to: 'downgrade' } | { to: 'grace'; graceEndsAt: Date; reason: string } | { to: 'suspended'; reason: string };

/** The next automatic change for a subscription at `now`, or null. Pure: tested with fixed dates. */
export function nextStep(s: Pick<SubRow, 'status' | 'trial_ends_at' | 'current_period_end' | 'grace_ends_at' | 'pending_plan_id' | 'pending_change_at'>
  & { cancel_requested_at?: Date | null }, now: Date, graceDays = GRACE_DAYS): Step | null {
  const paidState = s.status === 'active' || s.status === 'past_due';
  // Cancelled by the business: runs to the end of the paid period (or trial), then read-only. Data is kept.
  const runsUntil = s.status === 'trialing' ? s.trial_ends_at : paidState ? s.current_period_end : null;
  if (s.cancel_requested_at && runsUntil && runsUntil <= now) return { to: 'cancelled' };
  if (s.pending_plan_id && s.pending_change_at && s.pending_change_at <= now && (paidState || s.status === 'grace')) return { to: 'downgrade' };
  if (s.status === 'trialing' && s.trial_ends_at && s.trial_ends_at <= now)
    return { to: 'grace', graceEndsAt: addDays(s.trial_ends_at, graceDays), reason: 'Free trial ended' };
  if (paidState && s.current_period_end <= now)
    return { to: 'grace', graceEndsAt: addDays(s.current_period_end, graceDays), reason: 'Renewal not paid' };
  if (s.status === 'grace' && s.grace_ends_at && s.grace_ends_at <= now) return { to: 'suspended', reason: 'Not paid by the end of the grace period' };
  return null;
}

/** 7, 3 or 1 when that many days are left until `endsAt` (rounded up), else null. */
export function reminderDays(endsAt: Date | null, now: Date): number | null {
  if (!endsAt) return null;
  const d = Math.ceil((endsAt.getTime() - now.getTime()) / DAY);
  return REMINDER_DAYS.includes(d) ? d : null;
}

export async function notify(tx: Tx, tenantId: string, kind: string, title: string, body: string, dedupe: string) {
  const r = await tx`
    INSERT INTO notifications (tenant_id, audience, kind, title, body, link, dedupe_key)
    VALUES (${tenantId}, 'billing.manage', ${kind}, ${title.slice(0, 160)}, ${body.slice(0, 500)}, '/billing', ${dedupe})
    ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`;
  return r.count;
}

export async function logEvent(tx: Tx, e: { provider: 'platform' | 'system'; type: string; tenantId: string | null; actorId?: string | null; payload?: unknown }) {
  await tx`
    INSERT INTO billing_events (provider, event_id, event_type, tenant_id, actor_id, payload, status, processed_at)
    VALUES (${e.provider}, ${randomUUID()}, ${e.type}, ${e.tenantId}, ${e.actorId ?? null}, ${tx.json((e.payload ?? {}) as postgres.JSONValue)}, 'processed', now())`;
}

async function currentSub(tx: Tx, tenantId: string): Promise<SubRow | undefined> {
  const [s] = await tx<SubRow[]>`
    SELECT * FROM subscriptions WHERE tenant_id = ${tenantId} AND status IN ${tx(CURRENT)} ORDER BY created_at DESC LIMIT 1 FOR UPDATE`;
  return s;
}

/**
 * Daily job: applies due downgrades, moves expired trials / unpaid periods to grace and expired grace to suspended
 * (read-only; nothing is deleted), sends reminders and raises renewal invoices in manual mode. Safe to re-run.
 */
export async function runLifecycle(tx: Tx, now: Date, onlyTenant?: string) {
  const out = { transitions: 0, reminders: 0, invoices: 0 };
  const subs = await tx<SubRow[]>`
    SELECT * FROM subscriptions WHERE status IN ('trialing','active','past_due','grace')
      AND (${onlyTenant ?? null}::uuid IS NULL OR tenant_id = ${onlyTenant ?? null}::uuid)
    ORDER BY created_at FOR UPDATE`;
  for (const s of subs) {
    for (let i = 0; i < 4; i++) {
      const step = nextStep(s, now);
      if (!step) break;
      out.transitions++;
      if (step.to === 'cancelled') {
        await tx`UPDATE subscriptions SET status = 'suspended', status_reason = 'Plan cancelled by the business', cancelled_at = ${now},
                 cancel_requested_at = NULL, pending_plan_id = NULL, pending_billing_cycle = NULL, pending_change_at = NULL WHERE id = ${s.id}`;
        await notify(tx, s.tenant_id, 'billing_cancelled', 'Your plan has ended',
          'You cancelled the plan. You can still see and download all your data. Choose a plan any time to continue.', `billing:${s.id}:cancelled`);
        await logEvent(tx, { provider: 'system', type: 'subscription.cancelled', tenantId: s.tenant_id, payload: { subscription: s.id, from: s.status } });
        Object.assign(s, { status: 'suspended', cancel_requested_at: null, pending_plan_id: null, pending_change_at: null, pending_billing_cycle: null });
      } else if (step.to === 'downgrade') {
        const [plan] = await tx<Plan[]>`SELECT * FROM subscription_plans WHERE id = ${s.pending_plan_id}`;
        const blocked = limitViolations(plan.limits, await usageOf(tx, s.tenant_id));
        const cycle = s.pending_billing_cycle!;
        if (blocked.length) {
          await notify(tx, s.tenant_id, 'billing_change_blocked', `Plan change to ${plan.name} not applied`,
            `Your usage is above the ${plan.name} limits: ${blocked.join('; ')}. You stay on your current plan.`, `billing:${s.id}:change_blocked:${s.pending_change_at!.toISOString()}`);
        } else {
          s.plan_id = plan.id; s.billing_cycle = cycle; s.price = String(planPrice(plan, cycle));
          await notify(tx, s.tenant_id, 'billing_plan_changed', `You are now on the ${plan.name} plan`, `${cycle === 'yearly' ? 'Yearly' : 'Monthly'} billing.`,
            `billing:${s.id}:changed:${s.pending_change_at!.toISOString()}`);
        }
        await tx`UPDATE subscriptions SET plan_id = ${s.plan_id}, billing_cycle = ${s.billing_cycle}, price = ${s.price},
                 pending_plan_id = NULL, pending_billing_cycle = NULL, pending_change_at = NULL WHERE id = ${s.id}`;
        await logEvent(tx, { provider: 'system', type: blocked.length ? 'plan_change.blocked' : 'plan_change.applied', tenantId: s.tenant_id, payload: { subscription: s.id, plan: plan.id, blocked } });
        s.pending_plan_id = s.pending_change_at = s.pending_billing_cycle = null;
      } else if (step.to === 'grace') {
        await tx`UPDATE subscriptions SET status = 'grace', grace_ends_at = ${step.graceEndsAt}, status_reason = ${step.reason} WHERE id = ${s.id}`;
        await notify(tx, s.tenant_id, 'billing_grace', `${step.reason}: please pay to continue`,
          `Your account becomes read-only on ${istDate(step.graceEndsAt)} unless the plan is paid. Your data is safe.`, `billing:${s.id}:grace:${step.graceEndsAt.toISOString()}`);
        await logEvent(tx, { provider: 'system', type: 'subscription.grace', tenantId: s.tenant_id, payload: { subscription: s.id, from: s.status, graceEndsAt: step.graceEndsAt } });
        Object.assign(s, { status: 'grace', grace_ends_at: step.graceEndsAt });
      } else {
        await tx`UPDATE subscriptions SET status = 'suspended', status_reason = ${step.reason} WHERE id = ${s.id}`;
        await notify(tx, s.tenant_id, 'billing_suspended', 'Account is now read-only',
          'You can still see all your data and download it, but cannot add or change anything until the plan is paid.', `billing:${s.id}:suspended:${s.grace_ends_at?.toISOString()}`);
        await logEvent(tx, { provider: 'system', type: 'subscription.suspended', tenantId: s.tenant_id, payload: { subscription: s.id } });
        s.status = 'suspended';
      }
    }

    // Reminders before the trial, the paid period or the grace period ends.
    const ends = s.status === 'trialing' ? s.trial_ends_at : s.status === 'grace' ? s.grace_ends_at
      : s.status === 'active' && Number(s.price) > 0 ? s.current_period_end : null;
    const days = reminderDays(ends, now);
    if (ends && days) {
      const what = s.cancel_requested_at ? 'Your cancelled plan ends' : s.status === 'trialing' ? 'Free trial ends' : s.status === 'grace' ? 'Account becomes read-only' : s.razorpay_subscription_id ? 'Plan renews automatically' : 'Plan renewal due';
      out.reminders += await notify(tx, s.tenant_id, `billing_reminder_${s.status}`, `${what} in ${days} day${days === 1 ? '' : 's'}`,
        `On ${istDate(ends)}. Open Plan & Billing to ${s.status === 'active' && s.razorpay_subscription_id ? 'review your plan' : 'choose or pay a plan'}.`,
        `billing:${s.id}:remind:${s.status}:${ends.toISOString()}:${days}`);
    }

    // Manual mode: raise the renewal invoice a week before the period ends (Razorpay bills its own subscriptions).
    if (s.status === 'active' && Number(s.price) > 0 && !s.razorpay_subscription_id && !s.cancel_requested_at
      && s.current_period_end > now && s.current_period_end <= addDays(now, 7)) {
      const planId = s.pending_plan_id ?? s.plan_id, cycle = s.pending_billing_cycle ?? s.billing_cycle;
      const [plan] = await tx<Plan[]>`SELECT * FROM subscription_plans WHERE id = ${planId}`;
      const r = await tx`
        INSERT INTO billing_invoices (tenant_id, subscription_id, plan_id, billing_cycle, kind, amount, period_start, period_end, due_at)
        VALUES (${s.tenant_id}, ${s.id}, ${planId}, ${cycle}, 'subscription', ${s.pending_plan_id ? planPrice(plan, cycle) : Number(s.price)},
                ${s.current_period_end}, ${addCycle(s.current_period_end, cycle)}, ${s.current_period_end})
        ON CONFLICT (subscription_id, period_start) WHERE kind = 'subscription' AND status <> 'void' AND period_start IS NOT NULL DO NOTHING`;
      out.invoices += r.count;
    }
  }
  return out;
}

// ---------- paying ----------
type Invoice = { id: string; tenant_id: string; subscription_id: string; plan_id: string; billing_cycle: Cycle; kind: string; amount: string;
  period_start: Date | null; period_end: Date | null; status: string; razorpay_subscription_id: string | null; number: string };

/** Applies a paid subscription invoice: the plan and the new period start now (or continue the paid period). */
export async function applyPaid(tx: Tx, inv: Invoice, now: Date, period?: { start: Date; end: Date }) {
  const sub = await currentSub(tx, inv.tenant_id);
  if (!sub) throw new Error(`no current subscription for tenant ${inv.tenant_id}`);
  if (inv.kind === 'upgrade') {
    // Manual-mode upgrade: the new plan applies only now that its prorated invoice is paid; the period is unchanged.
    const [plan] = await tx<Plan[]>`SELECT * FROM subscription_plans WHERE id = ${inv.plan_id}`;
    await tx`UPDATE subscriptions SET plan_id = ${plan.id}, price = ${planPrice(plan, sub.billing_cycle)},
             pending_plan_id = NULL, pending_billing_cycle = NULL, pending_change_at = NULL WHERE id = ${sub.id}`;
    await notify(tx, inv.tenant_id, 'billing_plan_changed', `You are now on the ${plan.name} plan`, `Upgrade invoice ${inv.number} is paid.`, `billing:${inv.id}:upgrade_paid`);
    return;
  }
  const p = period ?? (inv.period_start && inv.period_end && inv.period_end > now
    ? { start: inv.period_start, end: inv.period_end } : { start: now, end: addCycle(now, inv.billing_cycle) });
  const end = p.end, start = p.start >= end ? now : p.start;
  if (start > now && (sub.status === 'active' || sub.status === 'past_due')) {
    // Paid in advance: extend the period; a scheduled plan change still happens at its date.
    await tx`UPDATE subscriptions SET status = 'active', current_period_end = greatest(current_period_end, ${end}) WHERE id = ${sub.id}`;
    return;
  }
  await tx`
    UPDATE subscriptions SET plan_id = ${inv.plan_id}, billing_cycle = ${inv.billing_cycle}, price = ${inv.amount}, status = 'active',
      current_period_start = ${start}, current_period_end = ${end}, grace_ends_at = NULL, status_reason = NULL,
      razorpay_subscription_id = coalesce(${inv.razorpay_subscription_id}, razorpay_subscription_id),
      pending_plan_id = NULL, pending_billing_cycle = NULL, pending_change_at = NULL, cancel_requested_at = NULL, cancelled_at = NULL
    WHERE id = ${sub.id}`;
  // A new period started: an upgrade still unpaid from the old period no longer applies.
  await tx`UPDATE billing_invoices SET status = 'void', note = 'The period ended before this upgrade was paid'
           WHERE subscription_id = ${sub.id} AND kind = 'upgrade' AND status = 'due'`;
}

/** Platform admin: an offline payment (UPI / bank transfer / cheque) was received for this invoice. */
export async function markInvoicePaid(tx: Tx, adminId: string, invoiceId: string, reference: string, note: string | null, now = new Date()) {
  const [inv] = await tx<Invoice[]>`SELECT * FROM billing_invoices WHERE id = ${invoiceId} FOR UPDATE`;
  if (!inv) throw new UserError('Invoice not found.');
  if (inv.status !== 'due') throw new UserError(`Invoice ${inv.number} is already ${inv.status}.`);
  await tx`INSERT INTO billing_payments (tenant_id, invoice_id, amount, method, status, reference, note, recorded_by)
           VALUES (${inv.tenant_id}, ${inv.id}, ${inv.amount}, 'manual', 'captured', ${reference}, ${note}, ${adminId})`;
  await tx`UPDATE billing_invoices SET status = 'paid', paid_at = ${now} WHERE id = ${inv.id}`;
  await applyPaid(tx, inv, now);
  await logEvent(tx, { provider: 'platform', type: 'invoice.marked_paid', tenantId: inv.tenant_id, actorId: adminId, payload: { invoice: inv.number, amount: inv.amount, reference } });
  return inv;
}

// ---------- plan changes requested by the business ----------
export type ChooseResult =
  | { kind: 'checkout'; url: string; number: string }
  | { kind: 'invoice'; number: string; amount: number }
  | { kind: 'upgraded'; plan: string; due: number }
  | { kind: 'upgrade_pending'; plan: string; due: number; number: string }
  | { kind: 'scheduled'; plan: string; at: Date };

/**
 * Not paying yet (trial, grace, read-only): raises an invoice (and a Razorpay checkout when configured); the plan
 * switches only when the payment is confirmed. Paying already: a dearer plan on the same cycle applies now through
 * Razorpay (which charges the difference); in manual mode it waits for its prorated invoice to be marked paid.
 * Anything else applies at the period end. Blocked if usage exceeds the new limits or a cancellation is pending.
 */
export async function choosePlan(tx: Tx, ctx: { tenantId: string; userId: string }, planId: string, cycle: Cycle, now = new Date()): Promise<ChooseResult> {
  const [plan] = await tx<Plan[]>`SELECT * FROM subscription_plans WHERE id = ${planId} AND is_active AND is_public`;
  if (!plan) throw new UserError('This plan is not available.');
  const price = planPrice(plan, cycle);
  if (price <= 0) throw new UserError(`${plan.name} is priced on request. Please contact support.`);
  const sub = await currentSub(tx, ctx.tenantId);
  if (!sub) throw new UserError('No subscription found for this business. Please contact support.');
  if (sub.cancel_requested_at) throw new UserError('Your plan is set to end. Choose "Keep my plan" first, then change the plan.');
  const paying = (sub.status === 'active' || sub.status === 'past_due') && Number(sub.price) > 0;
  if (paying && sub.plan_id === plan.id && sub.billing_cycle === cycle && !sub.pending_plan_id) throw new UserError('You are already on this plan.');

  const blocked = limitViolations(plan.limits, await usageOf(tx, ctx.tenantId));
  if (blocked.length) {
    throw new UserError(`You cannot move to ${plan.name} yet. You have ${blocked.join(', ')}. Deactivate some first, then try again.`);
  }
  const rzpPlan = cycle === 'yearly' ? plan.razorpay_plan_yearly : plan.razorpay_plan_monthly;
  const online = razorpayConfigured() && !!rzpPlan;

  if (!paying) {
    // One open purchase invoice at a time.
    await tx`UPDATE billing_invoices SET status = 'void', note = 'Replaced by a newer plan choice'
             WHERE tenant_id = ${ctx.tenantId} AND status = 'due' AND kind = 'subscription' AND period_start IS NULL`;
    const rzp = online ? await createSubscription(rzpPlan!, cycle, { tenant_id: ctx.tenantId, plan_code: plan.name }) : null;
    const [inv] = await tx<{ number: string }[]>`
      INSERT INTO billing_invoices (tenant_id, subscription_id, plan_id, billing_cycle, kind, amount, razorpay_subscription_id)
      VALUES (${ctx.tenantId}, ${sub.id}, ${plan.id}, ${cycle}, 'subscription', ${price}, ${rzp?.id ?? null}) RETURNING number`;
    await logEvent(tx, { provider: 'platform', type: 'plan.chosen', tenantId: ctx.tenantId, actorId: ctx.userId, payload: { plan: plan.name, cycle, invoice: inv.number, online } });
    return rzp?.short_url ? { kind: 'checkout', url: rzp.short_url, number: inv.number } : { kind: 'invoice', number: inv.number, amount: price };
  }

  // One open upgrade at a time: a newer choice replaces an unpaid upgrade.
  await tx`UPDATE billing_invoices SET status = 'void', note = 'Replaced by a newer plan choice'
           WHERE tenant_id = ${ctx.tenantId} AND status = 'due' AND kind = 'upgrade'`;
  const [cur] = await tx<Plan[]>`SELECT * FROM subscription_plans WHERE id = ${sub.plan_id}`;
  const upgrade = cycle === sub.billing_cycle && monthlyValue(plan) > monthlyValue(cur);
  const viaRazorpay = online && !!sub.razorpay_subscription_id;
  if (upgrade) {
    if (viaRazorpay) await changeSubscriptionPlan(sub.razorpay_subscription_id!, rzpPlan!, 'now'); // Razorpay charges; the webhook records it
    const total = sub.current_period_end.getTime() - sub.current_period_start.getTime();
    const left = Math.max(0, sub.current_period_end.getTime() - now.getTime());
    const due = viaRazorpay ? 0 : Math.max(0, round2((price - Number(sub.price)) * (total > 0 ? left / total : 0)));
    if (due > 0) {
      // Manual mode: the current plan stays until this invoice is marked paid (applyPaid switches it).
      const [inv] = await tx<{ number: string }[]>`
        INSERT INTO billing_invoices (tenant_id, subscription_id, plan_id, billing_cycle, kind, amount, note)
        VALUES (${ctx.tenantId}, ${sub.id}, ${plan.id}, ${cycle}, 'upgrade', ${due}, ${`Upgrade from ${cur.name} for the rest of this period`})
        RETURNING number`;
      await logEvent(tx, { provider: 'platform', type: 'plan.upgrade_requested', tenantId: ctx.tenantId, actorId: ctx.userId, payload: { from: cur.name, to: plan.name, due, invoice: inv.number } });
      return { kind: 'upgrade_pending', plan: plan.name, due, number: inv.number };
    }
    await tx`UPDATE subscriptions SET plan_id = ${plan.id}, price = ${price},
             pending_plan_id = NULL, pending_billing_cycle = NULL, pending_change_at = NULL WHERE id = ${sub.id}`;
    await logEvent(tx, { provider: 'platform', type: 'plan.upgraded', tenantId: ctx.tenantId, actorId: ctx.userId, payload: { from: cur.name, to: plan.name, due } });
    return { kind: 'upgraded', plan: plan.name, due };
  }
  if (viaRazorpay) await changeSubscriptionPlan(sub.razorpay_subscription_id!, rzpPlan!, 'cycle_end');
  await tx`UPDATE subscriptions SET pending_plan_id = ${plan.id}, pending_billing_cycle = ${cycle}, pending_change_at = current_period_end WHERE id = ${sub.id}`;
  await logEvent(tx, { provider: 'platform', type: 'plan.change_scheduled', tenantId: ctx.tenantId, actorId: ctx.userId, payload: { from: cur.name, to: plan.name, cycle, at: sub.current_period_end } });
  return { kind: 'scheduled', plan: plan.name, at: sub.current_period_end };
}

export async function cancelPendingChange(tx: Tx, ctx: { tenantId: string; userId: string }) {
  const sub = await currentSub(tx, ctx.tenantId);
  if (!sub?.pending_plan_id) throw new UserError('There is no scheduled plan change.');
  if (sub.razorpay_subscription_id && razorpayConfigured()) await cancelScheduledChanges(sub.razorpay_subscription_id);
  await tx`UPDATE subscriptions SET pending_plan_id = NULL, pending_billing_cycle = NULL, pending_change_at = NULL WHERE id = ${sub.id}`;
  await logEvent(tx, { provider: 'platform', type: 'plan.change_cancelled', tenantId: ctx.tenantId, actorId: ctx.userId });
}

// ---------- cancelling by the business ----------
/** The plan runs to the end of the paid period (or trial), then the account becomes read-only. Nothing is deleted. */
export async function requestCancel(tx: Tx, ctx: { tenantId: string; userId: string }, now = new Date()) {
  const sub = await currentSub(tx, ctx.tenantId);
  if (!sub || !['trialing', 'active', 'past_due'].includes(sub.status)) throw new UserError('Only a running plan can be cancelled.');
  if (sub.cancel_requested_at) throw new UserError('Your plan is already set to end.');
  const endsAt = (sub.status === 'trialing' ? sub.trial_ends_at : null) ?? sub.current_period_end;
  if (sub.razorpay_subscription_id && razorpayConfigured()) await cancelSubscription(sub.razorpay_subscription_id); // stops renewals at cycle end
  await tx`UPDATE subscriptions SET cancel_requested_at = ${now},
           pending_plan_id = NULL, pending_billing_cycle = NULL, pending_change_at = NULL WHERE id = ${sub.id}`;
  const voided = await tx<{ number: string }[]>`
    UPDATE billing_invoices SET status = 'void', note = 'Plan cancelled by the business'
    WHERE subscription_id = ${sub.id} AND status = 'due' RETURNING number`;
  await logEvent(tx, { provider: 'platform', type: 'plan.cancel_requested', tenantId: ctx.tenantId, actorId: ctx.userId,
    payload: { subscription: sub.id, endsAt, voided: voided.map((v) => v.number) } });
  return { subscriptionId: sub.id, endsAt };
}

/** Undo before the end date: the plan simply continues. */
export async function undoCancel(tx: Tx, ctx: { tenantId: string; userId: string }) {
  const sub = await currentSub(tx, ctx.tenantId);
  if (!sub?.cancel_requested_at) throw new UserError('Your plan is not set to end.');
  // ponytail: Razorpay cannot resume a subscription cancelled at cycle end, so renewals move to invoices (manual
  // payment). Create a fresh Razorpay subscription here if online renewal after an undo matters.
  const autoStopped = !!sub.razorpay_subscription_id && razorpayConfigured();
  await tx`UPDATE subscriptions SET cancel_requested_at = NULL,
           razorpay_subscription_id = ${autoStopped ? null : sub.razorpay_subscription_id} WHERE id = ${sub.id}`;
  await logEvent(tx, { provider: 'platform', type: 'plan.cancel_undone', tenantId: ctx.tenantId, actorId: ctx.userId, payload: { subscription: sub.id, autoStopped } });
  return { subscriptionId: sub.id, autoStopped };
}

// ---------- Razorpay webhooks ----------
type RzpEvent = {
  event?: string;
  payload?: {
    subscription?: { entity?: { id?: string; current_start?: number | null; current_end?: number | null } };
    payment?: { entity?: { id?: string; amount?: number; subscription_id?: string; error_description?: string } };
  };
};
export type EventResult = 'processed' | 'ignored' | 'duplicate' | 'failed';

/**
 * Stores the (already signature-verified) event once per event id, then applies it. A repeat of a stored event is a
 * no-op ('duplicate'); a previously failed one is retried.
 */
export async function handleRazorpayEvent(tx: Tx, eventId: string, raw: string, now = new Date()): Promise<EventResult> {
  let ev: RzpEvent;
  try { ev = JSON.parse(raw); } catch { ev = {}; }
  const type = String(ev.event ?? 'unknown').slice(0, 80);
  const [row] = await tx<{ id: string }[]>`
    INSERT INTO billing_events (provider, event_id, event_type, payload)
    VALUES ('razorpay', ${eventId.slice(0, 120)}, ${type}, ${tx.json(ev as postgres.JSONValue)})
    ON CONFLICT (provider, event_id) DO UPDATE SET received_at = now() WHERE billing_events.status = 'failed'
    RETURNING id`;
  if (!row) return 'duplicate';
  try {
    const r = await tx.savepoint((sp) => applyRazorpayEvent(sp as unknown as Tx, type, ev, now));
    await tx`UPDATE billing_events SET status = ${r.status}, tenant_id = ${r.tenantId}, error = ${r.note ?? null}, processed_at = now() WHERE id = ${row.id}`;
    return r.status;
  } catch (e) {
    console.error('[billing webhook] failed', type, e);
    await tx`UPDATE billing_events SET status = 'failed', error = ${String((e as Error).message).slice(0, 500)}, processed_at = now() WHERE id = ${row.id}`;
    return 'failed';
  }
}

async function applyRazorpayEvent(tx: Tx, type: string, ev: RzpEvent, now: Date):
  Promise<{ status: 'processed' | 'ignored'; tenantId: string | null; note?: string }> {
  const subE = ev.payload?.subscription?.entity, payE = ev.payload?.payment?.entity;
  const rzpId = subE?.id ?? payE?.subscription_id;
  if (!rzpId) return { status: 'ignored', tenantId: null, note: 'No subscription in this event' };
  // The business is found only through ids we stored ourselves, never through notes or the browser.
  const [link] = await tx<{ tenant_id: string }[]>`
    SELECT tenant_id FROM subscriptions WHERE razorpay_subscription_id = ${rzpId}
    UNION ALL SELECT tenant_id FROM billing_invoices WHERE razorpay_subscription_id = ${rzpId} LIMIT 1`;
  if (!link) return { status: 'ignored', tenantId: null, note: `Unknown Razorpay subscription ${rzpId}` };
  const tenantId = link.tenant_id;
  const amount = round2((payE?.amount ?? 0) / 100); // paise → rupees

  switch (type) {
    case 'subscription.activated':
    case 'subscription.charged': {
      const period = subE?.current_start && subE?.current_end
        ? { start: new Date(subE.current_start * 1000), end: new Date(subE.current_end * 1000) } : undefined;
      let [inv] = await tx<Invoice[]>`
        SELECT * FROM billing_invoices WHERE tenant_id = ${tenantId} AND razorpay_subscription_id = ${rzpId} AND status = 'due' AND kind = 'subscription'
        ORDER BY created_at DESC LIMIT 1 FOR UPDATE`;
      if (!inv) {
        if (type === 'subscription.activated' || !payE?.id) return { status: 'ignored', tenantId, note: 'Nothing to activate' };
        const sub = await currentSub(tx, tenantId); // a renewal charge: bill the current plan
        if (!sub) return { status: 'ignored', tenantId, note: 'No current subscription' };
        [inv] = await tx<Invoice[]>`
          INSERT INTO billing_invoices (tenant_id, subscription_id, plan_id, billing_cycle, kind, amount, period_start, period_end, razorpay_subscription_id)
          VALUES (${tenantId}, ${sub.id}, ${sub.plan_id}, ${sub.billing_cycle}, 'subscription', ${amount}, ${period?.start ?? null}, ${period?.end ?? null}, ${rzpId})
          RETURNING *`;
      }
      if (type === 'subscription.charged' && payE?.id) {
        await tx`INSERT INTO billing_payments (tenant_id, invoice_id, amount, method, status, reference)
                 VALUES (${tenantId}, ${inv.id}, ${amount}, 'razorpay', 'captured', ${payE.id})
                 ON CONFLICT (reference) WHERE method = 'razorpay' DO NOTHING`;
        await tx`UPDATE billing_invoices SET status = 'paid', paid_at = ${now} WHERE id = ${inv.id}`;
      }
      await applyPaid(tx, inv, now, period);
      return { status: 'processed', tenantId };
    }
    case 'subscription.halted': {
      const graceEnds = addDays(now, GRACE_DAYS);
      const r = await tx`UPDATE subscriptions SET status = 'grace', grace_ends_at = ${graceEnds}, status_reason = 'Automatic payments failed'
                         WHERE tenant_id = ${tenantId} AND razorpay_subscription_id = ${rzpId} AND status IN ('active','past_due')`;
      if (r.count) await notify(tx, tenantId, 'billing_grace', 'Automatic payments failed',
        `Please update your payment method. Your account becomes read-only on ${istDate(graceEnds)}.`, `billing:${rzpId}:halted:${graceEnds.toISOString().slice(0, 10)}`);
      return { status: 'processed', tenantId };
    }
    case 'subscription.cancelled':
      await tx`UPDATE subscriptions SET status_reason = 'Automatic renewal cancelled. The plan stays until the period ends.'
               WHERE tenant_id = ${tenantId} AND razorpay_subscription_id = ${rzpId} AND status IN ${tx(CURRENT)}`;
      return { status: 'processed', tenantId };
    case 'payment.failed': {
      if (payE?.id) {
        await tx`INSERT INTO billing_payments (tenant_id, amount, method, status, reference, note)
                 VALUES (${tenantId}, ${amount}, 'razorpay', 'failed', ${payE.id}, ${payE.error_description?.slice(0, 300) ?? null})
                 ON CONFLICT (reference) WHERE method = 'razorpay' DO NOTHING`;
      }
      const r = await tx`UPDATE subscriptions SET status = 'past_due' WHERE tenant_id = ${tenantId} AND razorpay_subscription_id = ${rzpId} AND status = 'active'`;
      if (r.count) await notify(tx, tenantId, 'billing_payment_failed', 'A plan payment failed', 'Razorpay will retry. Please check your card or UPI mandate.', `billing:${payE?.id ?? rzpId}:failed`);
      return { status: 'processed', tenantId };
    }
    default:
      return { status: 'ignored', tenantId, note: 'Event type not used' };
  }
}
