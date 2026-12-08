'use server';
// Two-step login: verify at login, set up (at login when required, or from My Account), new recovery codes, turn off.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { appDb, withTenant, withUser } from '@/lib/db';
import { UserError } from '@/lib/errors';
import { runAction, type FormState } from '@/lib/forms';
import { beginEnrolment, confirmEnrolment, disableMfa, issueRecoveryCodes, verifyMfaCode } from '@/lib/mfa';
import { hit, waitText } from '@/lib/ratelimit';
import { auditEvent, completeMfa, getMfaPendingSession, getSession, requestMeta, requireTenant, type Session } from '@/lib/session';

const codeSchema = z.object({ code: z.string().trim().min(6, 'Enter the 6-digit code.').max(40) });

/** Lockout: 10 code attempts per 15 minutes and 30 per day for a user, 50 per 15 minutes per network. */
async function assertCodeAttemptAllowed(userId: string) {
  const { ip } = await requestMeta();
  for (const [key, max, win] of [[`mfa:user:${userId}`, 10, 900], [`mfa:day:${userId}`, 30, 86400], [`mfa:ip:${ip}`, 50, 900]] as const) {
    const r = await hit(key, max, win);
    if (!r.ok) throw new UserError(`Too many codes tried. For your safety, please wait ${waitText(r.retryAfter)}.`);
  }
}

function readCode(fd: FormData) {
  const p = codeSchema.safeParse(Object.fromEntries(fd));
  if (!p.success) throw new UserError(p.error.issues[0].message);
  return p.data.code;
}

/** Login step 2 for users who have MFA on. */
export async function mfaVerifyAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const s = await getMfaPendingSession();
    if (!s || s.mfaPending !== 'verify') redirect('/login');
    const code = readCode(fd);
    await assertCodeAttemptAllowed(s.user.id);
    const how = await withUser(s.user.id, (tx) => verifyMfaCode(tx, s.user.id, code));
    if (!how) {
      await auditEvent({ tenantId: s.tenantId, userId: s.user.id, action: 'auth.mfa_failed', entity: 'users', entityId: s.user.id });
      return { error: 'That code is not right, or it was already used. Wait for the next code and try again.' };
    }
    await completeMfa(s);
    await auditEvent({ tenantId: s.tenantId, userId: s.user.id, action: 'auth.mfa_verified', entity: 'users', entityId: s.user.id, data: { method: how } });
    redirect(how === 'recovery' ? '/profile?mfa=recovery-used' : '/');
  });
}

/** Signed-in user, or a login that must set up MFA before continuing. */
async function enrollingUser(): Promise<{ s: Session; atLogin: boolean }> {
  const pending = await getMfaPendingSession();
  if (pending?.mfaPending === 'enrol') return { s: pending, atLogin: true };
  const s = await getSession();
  if (!s) redirect('/login');
  return { s, atLogin: false };
}

/** My Account → "Set up two-step login": makes a new secret and shows it. */
export async function mfaStartAction() {
  const s = await getSession();
  if (!s) redirect('/login');
  await withUser(s.user.id, (tx) => beginEnrolment(tx, s.user.id)); // null when already on: nothing to start
  revalidatePath('/profile');
  redirect('/profile?mfa=setup#mfa');
}

/** Confirms set-up with the first code. Recovery codes are returned once, to be shown to the user. */
export async function mfaEnrolAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const { s, atLogin } = await enrollingUser();
    const code = readCode(fd);
    await assertCodeAttemptAllowed(s.user.id);
    const codes = await withUser(s.user.id, (tx) => confirmEnrolment(tx, s.user.id, code));
    if (!codes) return { error: 'That code is not right. Check the time on your phone is automatic, then enter the newest code.' };
    // At login: finish step 2 on the same session. Swapping the cookie here would re-render /mfa (now not pending),
    // which redirects away before the recovery codes are shown. The token was minted by the password step moments ago.
    if (atLogin) await appDb()`UPDATE sessions SET mfa_pending = NULL WHERE id = ${s.id} AND mfa_pending = 'enrol'`;
    await auditEvent({ tenantId: s.tenantId, userId: s.user.id, action: 'auth.mfa_enabled', entity: 'users', entityId: s.user.id });
    if (!atLogin) revalidatePath('/profile');
    return { ok: 'Two-step login is on.', data: { codes: codes.join('\n') } };
  });
}

/** New recovery codes (old unused ones stop working). Needs a current code. */
export async function mfaNewCodesAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const s = await getSession();
    if (!s) redirect('/login');
    const code = readCode(fd);
    await assertCodeAttemptAllowed(s.user.id);
    const codes = await withUser(s.user.id, async (tx) => ((await verifyMfaCode(tx, s.user.id, code)) ? issueRecoveryCodes(tx, s.user.id) : null));
    if (!codes) return { error: 'That code is not right, or it was already used.' };
    await auditEvent({ tenantId: s.tenantId, userId: s.user.id, action: 'auth.mfa_codes_renewed', entity: 'users', entityId: s.user.id });
    revalidatePath('/profile');
    return { ok: 'New recovery codes made. The old ones no longer work.', data: { codes: codes.join('\n') } };
  });
}

/** Turns MFA off. Refused for Super Admin / Brand Admin accounts that must use it. Needs a current code. */
export async function mfaDisableAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const s = await getSession();
    if (!s) redirect('/login');
    const code = readCode(fd);
    const [{ required }] = await withUser(s.user.id, (tx) => tx<{ required: boolean }[]>`SELECT auth_mfa_required(${s.user.id}) AS required`);
    if (required) throw new UserError('Your account must use two-step login, so it cannot be turned off. You can set it up again on a new phone instead.');
    await assertCodeAttemptAllowed(s.user.id);
    const ok = await withUser(s.user.id, async (tx) => {
      if (!(await verifyMfaCode(tx, s.user.id, code))) return false;
      await disableMfa(tx, s.user.id);
      return true;
    });
    if (!ok) return { error: 'That code is not right, or it was already used.' };
    await auditEvent({ tenantId: s.tenantId, userId: s.user.id, action: 'auth.mfa_disabled', entity: 'users', entityId: s.user.id });
    revalidatePath('/profile');
    return { ok: 'Two-step login is off.' };
  });
}

/** Business setting: must Brand Admins use two-step login? Only a Brand Admin may change it. */
export async function setTenantMfaRequiredAction(fd: FormData) {
  const ctx = await requireTenant('settings.manage');
  if (ctx.role.code !== 'brand_admin') redirect('/no-access');
  const required = fd.get('required') === 'on';
  await withTenant(ctx, (tx) => tx`UPDATE tenants SET mfa_required = ${required} WHERE id = ${ctx.tenantId}`);
  revalidatePath('/settings');
  redirect('/settings?saved=mfa');
}
