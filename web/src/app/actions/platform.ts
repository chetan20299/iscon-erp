'use server';
// Super Admin actions. Each one verifies is_platform_admin before touching the platform role.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { withPlatform } from '@/lib/db';
import { UserError, isUniqueViolation } from '@/lib/errors';
import { optional, parseForm, req, runAction, uuid, type FormState } from '@/lib/forms';
import { adminResetMfa } from '@/lib/mfa';
import { FEATURES, LIMITS, type LimitKey } from '@/lib/plans';
import { auditEvent, requirePlatformAdmin } from '@/lib/session';

const statusSchema = z.object({
  tenantId: uuid,
  status: z.enum(['active', 'suspended']),
  reason: optional(300),
});

export async function setTenantStatusAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const admin = await requirePlatformAdmin();
    const p = parseForm(statusSchema, fd);
    if (!p.ok) return p.state;
    const { tenantId, status, reason } = p.data;
    if (status === 'suspended' && !reason) return { fieldErrors: { reason: ['Write why the account is suspended.'] } };
    await withPlatform(admin.user.id, async (tx) => {
      await tx`UPDATE tenants SET status = ${status}, status_reason = ${reason ?? null} WHERE id = ${tenantId}`;
      // Suspension takes effect immediately: end every session open on this tenant.
      if (status === 'suspended') await tx`UPDATE sessions SET revoked_at = now() WHERE tenant_id = ${tenantId} AND revoked_at IS NULL`;
    });
    revalidatePath('/platform/tenants');
    return { ok: status === 'suspended' ? 'Account suspended. Users were logged out. No data was deleted.' : 'Account activated.' };
  });
}

const changePlanSchema = z.object({
  tenantId: uuid,
  planId: uuid,
  status: z.enum(['trialing', 'active']),
  billingCycle: z.enum(['monthly', 'yearly']),
  price: z.coerce.number('Enter a price.').min(0, 'Price cannot be negative.').max(10_000_000),
  months: z.coerce.number().int().min(1, 'At least 1 month.').max(60, 'At most 60 months.'),
});

/** Manual plan assignment (negotiated Enterprise deals, special terms). Offline payments of normal invoices use Billing → Mark paid. */
export async function changeTenantPlanAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const admin = await requirePlatformAdmin();
    const p = parseForm(changePlanSchema, fd);
    if (!p.ok) return p.state;
    const d = p.data;
    await withPlatform(admin.user.id, async (tx) => {
      const [plan] = await tx`SELECT id FROM subscription_plans WHERE id = ${d.planId}`;
      if (!plan) throw new UserError('Plan not found.');
      // Close the current subscription (history is kept) and open the new one, atomically.
      await tx`UPDATE subscriptions SET status = 'cancelled', cancelled_at = now()
               WHERE tenant_id = ${d.tenantId} AND status IN ('trialing','active','past_due','grace','suspended')`;
      await tx`
        INSERT INTO subscriptions (tenant_id, plan_id, status, billing_cycle, price, trial_ends_at, current_period_end)
        VALUES (${d.tenantId}, ${d.planId}, ${d.status}, ${d.billingCycle}, ${d.price},
                ${d.status === 'trialing' ? tx`now() + make_interval(months => ${d.months})` : null},
                now() + make_interval(months => ${d.months}))`;
    });
    revalidatePath('/platform/tenants');
    revalidatePath('/platform');
    return { ok: 'Plan updated.' };
  });
}

const limitField = z.string().trim().transform((v, ctx) => {
  if (v === '') return null; // empty = unlimited
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) { ctx.addIssue({ code: 'custom', message: 'Whole number, or leave empty for unlimited.' }); return z.NEVER; }
  return n;
});

const rzpPlan = z.string().trim().refine((v) => v === '' || /^plan_[A-Za-z0-9]{6,40}$/.test(v), 'Razorpay plan ids look like plan_XXXXXXXX.')
  .transform((v) => v || null);

const planSchema = z.object({
  id: z.uuid().optional().or(z.literal('').transform(() => undefined)),
  code: z.string().trim().toLowerCase().regex(/^[a-z0-9_]{2,40}$/, 'Use 2-40 lowercase letters, numbers or _.'),
  name: req('Plan name', 60),
  description: optional(300),
  priceMonthly: z.coerce.number('Enter a price.').min(0).max(10_000_000),
  priceYearly: z.coerce.number('Enter a price.').min(0).max(100_000_000),
  trialDays: z.coerce.number().int().min(0).max(365),
  sortOrder: z.coerce.number().int().min(0).max(1000),
  razorpayPlanMonthly: rzpPlan,
  razorpayPlanYearly: rzpPlan,
  ...Object.fromEntries(Object.keys(LIMITS).map((k) => [k, limitField])) as Record<LimitKey, typeof limitField>,
});

export async function savePlanAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const admin = await requirePlatformAdmin();
    const p = parseForm(planSchema, fd);
    if (!p.ok) return p.state;
    const d = p.data;
    const limits = Object.fromEntries(Object.keys(LIMITS).map((k) => [k, d[k as LimitKey]]));
    const features = fd.getAll('features').map(String).filter((f) => f in FEATURES);
    const isActive = fd.get('isActive') === 'on', isPublic = fd.get('isPublic') === 'on';
    const id = await withPlatform(admin.user.id, async (tx) => {
      try {
        if (d.id) {
          await tx`UPDATE subscription_plans SET code = ${d.code}, name = ${d.name}, description = ${d.description ?? ''},
                   price_monthly = ${d.priceMonthly}, price_yearly = ${d.priceYearly}, trial_days = ${d.trialDays},
                   limits = ${tx.json(limits)}, features = ${features}, is_active = ${isActive}, is_public = ${isPublic}, sort_order = ${d.sortOrder},
                   razorpay_plan_monthly = ${d.razorpayPlanMonthly}, razorpay_plan_yearly = ${d.razorpayPlanYearly}
                   WHERE id = ${d.id}`;
          return d.id;
        }
        const [r] = await tx<{ id: string }[]>`
          INSERT INTO subscription_plans (code, name, description, price_monthly, price_yearly, trial_days, limits, features, is_active, is_public, sort_order,
                                          razorpay_plan_monthly, razorpay_plan_yearly)
          VALUES (${d.code}, ${d.name}, ${d.description ?? ''}, ${d.priceMonthly}, ${d.priceYearly}, ${d.trialDays},
                  ${tx.json(limits)}, ${features}, ${isActive}, ${isPublic}, ${d.sortOrder}, ${d.razorpayPlanMonthly}, ${d.razorpayPlanYearly}) RETURNING id`;
        return r.id;
      } catch (e) {
        if (isUniqueViolation(e)) throw new UserError('Another plan already uses this code.');
        throw e;
      }
    });
    revalidatePath('/platform/plans');
    redirect(`/platform/plans/${id}?saved=1`);
  });
}

const mfaResetSchema = z.object({ userId: uuid, reason: req('Reason (how you checked who is asking)', 300) });

/** Locked-out user (lost phone and recovery codes): turn two-step login off, revoke codes, end sessions. Audited. */
export async function resetUserMfaAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const admin = await requirePlatformAdmin();
    const p = parseForm(mfaResetSchema, fd);
    if (!p.ok) return p.state;
    const { userId, reason } = p.data;
    if (userId === admin.user.id) throw new UserError('You cannot reset your own two-step login. Ask another Super Admin.');
    const r = await withPlatform(admin.user.id, async (tx) => {
      const [u] = await tx`SELECT id FROM users WHERE id = ${userId}`;
      if (!u) throw new UserError('User not found.');
      const r = await adminResetMfa(tx, userId);
      if (!r.mfaWasOn && !r.codesRevoked) throw new UserError('Two-step login is not turned on for this user.');
      return r;
    });
    await auditEvent({ tenantId: null, userId: admin.user.id, action: 'auth.mfa_reset_by_admin', entity: 'users', entityId: userId, data: { reason, ...r } });
    revalidatePath('/platform/users');
    return { ok: `Two-step login is off for this user. ${r.sessionsEnded} session${r.sessionsEnded === 1 ? '' : 's'} ended. They set it up again at their next login if it is required.` };
  });
}
