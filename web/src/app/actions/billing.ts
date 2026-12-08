'use server';
// Phase 8 billing actions. Tenant side needs billing.manage (allowed even in read-only mode, so a business can pay).
// Platform side needs is_platform_admin. Writes run as erp_platform with an explicit tenant id: tenants can only read
// their subscription, invoices and payments.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { CURRENT, cancelPendingChange, choosePlan, logEvent, markInvoicePaid, requestCancel, undoCancel } from '@/lib/billing';
import { inr2 as inr } from '@/components/ui';
import { withPlatform } from '@/lib/db';
import { UserError } from '@/lib/errors';
import { optional, parseForm, req, runAction, uuid, type FormState } from '@/lib/forms';
import { auditEvent, requirePlatformAdmin, requireTenant } from '@/lib/session';

const done = () => { revalidatePath('/billing'); revalidatePath('/platform/billing'); };
const dateIst = (d: Date) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' }).format(d);

// ---------- tenant ----------
const chooseSchema = z.object({ planId: uuid, cycle: z.enum(['monthly', 'yearly']) });

export async function choosePlanAction(_: FormState, fd: FormData): Promise<FormState> {
  const go = { checkout: '' };
  const state = await runAction(fd, async () => {
    const ctx = await requireTenant('billing.manage');
    const p = parseForm(chooseSchema, fd);
    if (!p.ok) return p.state;
    const r = await withPlatform(ctx.userId, (tx) => choosePlan(tx, ctx, p.data.planId, p.data.cycle));
    done();
    switch (r.kind) {
      case 'checkout': go.checkout = r.url; return {};
      case 'invoice': return { ok: `Invoice ${r.number} for ${inr(r.amount)} is ready below. Pay by UPI or bank transfer and send us the reference; your plan starts as soon as we confirm the payment.` };
      case 'upgraded': return { ok: `You are now on ${r.plan}.${r.due > 0 ? ` An invoice for ${inr(r.due)} (rest of this period) is added below.` : ''}` };
      case 'upgrade_pending': return { ok: `Upgrade to ${r.plan} is waiting for payment. Invoice ${r.number} for ${inr(r.due)} is added below. You stay on your current plan until we confirm the payment.` };
      case 'scheduled': return { ok: `${r.plan} starts on ${dateIst(r.at)}, when your current period ends.` };
    }
  });
  if (go.checkout) redirect(go.checkout); // Razorpay hosted payment page; the payment is confirmed only by the webhook
  return state;
}

export async function cancelPlanChangeAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('billing.manage');
    await withPlatform(ctx.userId, (tx) => cancelPendingChange(tx, ctx));
    done();
    return { ok: 'Scheduled plan change cancelled. You stay on your current plan.' };
  });
}

export async function cancelPlanAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('billing.manage');
    const r = await withPlatform(ctx.userId, (tx) => requestCancel(tx, ctx));
    await auditEvent({ tenantId: ctx.tenantId, userId: ctx.userId, action: 'billing.plan_cancelled', entity: 'subscriptions', entityId: r.subscriptionId, data: { endsAt: r.endsAt } });
    done();
    return { ok: `Your plan ends on ${dateIst(r.endsAt)}. Until then everything works as now. After that the account is read-only and all your data is kept.` };
  });
}

export async function undoCancelAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('billing.manage');
    const r = await withPlatform(ctx.userId, (tx) => undoCancel(tx, ctx));
    await auditEvent({ tenantId: ctx.tenantId, userId: ctx.userId, action: 'billing.plan_cancel_undone', entity: 'subscriptions', entityId: r.subscriptionId });
    done();
    return { ok: `Cancellation undone. Your plan continues.${r.autoStopped ? ' Automatic payments stay off, so you will get an invoice for the next period.' : ''}` };
  });
}

// ---------- platform ----------
const paidSchema = z.object({ invoiceId: uuid, reference: req('Payment reference (UTR / cheque no.)', 120), note: optional(300) });

export async function markInvoicePaidAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const admin = await requirePlatformAdmin();
    const p = parseForm(paidSchema, fd);
    if (!p.ok) return p.state;
    const inv = await withPlatform(admin.user.id, (tx) => markInvoicePaid(tx, admin.user.id, p.data.invoiceId, p.data.reference, p.data.note ?? null));
    done();
    return { ok: `Invoice ${inv.number} marked paid. ${inv.kind === 'upgrade' ? 'The upgrade now applies.' : 'The plan is active.'}` };
  });
}

const voidSchema = z.object({ invoiceId: uuid, reason: req('Reason', 300) });

export async function voidInvoiceAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const admin = await requirePlatformAdmin();
    const p = parseForm(voidSchema, fd);
    if (!p.ok) return p.state;
    await withPlatform(admin.user.id, async (tx) => {
      const [inv] = await tx`UPDATE billing_invoices SET status = 'void', note = ${p.data.reason} WHERE id = ${p.data.invoiceId} AND status = 'due'
                             RETURNING tenant_id, number`;
      if (!inv) throw new UserError('Only an unpaid invoice can be cancelled.');
      await logEvent(tx, { provider: 'platform', type: 'invoice.voided', tenantId: inv.tenant_id, actorId: admin.user.id, payload: { invoice: inv.number, reason: p.data.reason } });
    });
    done();
    return { ok: 'Invoice cancelled.' };
  });
}

const extendSchema = z.object({
  tenantId: uuid,
  days: z.coerce.number('Enter the number of days.').int().min(1, 'At least 1 day.').max(90, 'At most 90 days.'),
  reason: optional(300),
});

/** Gives more trial days. Also lifts a trial that already ran into grace or read-only. */
export async function extendTrialAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const admin = await requirePlatformAdmin();
    const p = parseForm(extendSchema, fd);
    if (!p.ok) return p.state;
    const { tenantId, days, reason } = p.data;
    const end = await withPlatform(admin.user.id, async (tx) => {
      const [s] = await tx<{ id: string; trial_ends_at: Date | null }[]>`
        UPDATE subscriptions SET status = 'trialing',
          trial_ends_at = greatest(coalesce(trial_ends_at, now()), now()) + make_interval(days => ${days}),
          current_period_end = greatest(current_period_end, greatest(coalesce(trial_ends_at, now()), now()) + make_interval(days => ${days})),
          grace_ends_at = NULL, status_reason = ${reason ?? null}
        WHERE tenant_id = ${tenantId} AND status IN ${tx(CURRENT)} AND (status = 'trialing' OR trial_ends_at IS NOT NULL AND status IN ('grace','suspended'))
        RETURNING id, trial_ends_at`;
      if (!s) throw new UserError('Only a trial (or a trial that has run out) can be extended. Use Change plan for paid plans.');
      await logEvent(tx, { provider: 'platform', type: 'trial.extended', tenantId, actorId: admin.user.id, payload: { days, reason, until: s.trial_ends_at } });
      return s.trial_ends_at!;
    });
    done();
    return { ok: `Trial extended to ${dateIst(end)}.` };
  });
}

const subStatusSchema = z.object({
  tenantId: uuid,
  status: z.enum(['suspended', 'active']),
  reason: req('Reason', 300),
  days: z.coerce.number().int().min(1).max(366).default(30),
});

/** Read-only switch for the subscription (data is kept). Reactivation gives at least `days` of paid access. */
export async function setSubscriptionStatusAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const admin = await requirePlatformAdmin();
    const p = parseForm(subStatusSchema, fd);
    if (!p.ok) return p.state;
    const { tenantId, status, reason, days } = p.data;
    await withPlatform(admin.user.id, async (tx) => {
      const r = status === 'suspended'
        ? await tx`UPDATE subscriptions SET status = 'suspended', status_reason = ${reason}
                   WHERE tenant_id = ${tenantId} AND status IN ('trialing','active','past_due','grace')`
        : await tx`UPDATE subscriptions SET status = 'active', status_reason = ${reason}, grace_ends_at = NULL,
                     current_period_end = greatest(current_period_end, now() + make_interval(days => ${days}))
                   WHERE tenant_id = ${tenantId} AND status IN ('suspended','grace','past_due')`;
      if (!r.count) throw new UserError(status === 'suspended' ? 'There is no running subscription to suspend.' : 'This subscription is not suspended.');
      await logEvent(tx, { provider: 'platform', type: status === 'suspended' ? 'subscription.suspended' : 'subscription.reactivated', tenantId, actorId: admin.user.id, payload: { reason, days } });
    });
    done();
    return { ok: status === 'suspended' ? 'Subscription suspended. The business can still view and export its data.' : 'Subscription reactivated.' };
  });
}
