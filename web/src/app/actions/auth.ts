'use server';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { appDb, withPlatform, withUser } from '@/lib/db';
import { UserError } from '@/lib/errors';
import { email, parseForm, phone, req, optional, runAction, stickyValues, type FormState } from '@/lib/forms';
import { DUMMY_HASH, hashPassword, passwordProblems, verifyPassword } from '@/lib/password';
import { hit, waitText } from '@/lib/ratelimit';
import { auditEvent, endSession, getSession, requestMeta, setSessionTenant, startSession } from '@/lib/session';
import { registerTenant } from '@/lib/tenants';

const MAX_FAILS_PER_EMAIL = 5;
const MAX_FAILS_PER_IP = 30;

export async function loginAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const p = parseForm(z.object({ email, password: z.string().min(1, 'Enter your password.').max(128) }), fd);
    if (!p.ok) return p.state;
    const { email: em, password } = p.data;
    const { ip } = await requestMeta();
    const db = appDb();
    // Any attempt, right or wrong: stops password spraying across many emails from one network.
    const rl = await hit(`login:ip:${ip}`, 60, 60);
    if (!rl.ok) return { error: `Too many login attempts from this network. Please wait ${waitText(rl.retryAfter)}.`, values: stickyValues(fd) };

    const [fails] = await db<{ by_email: number; by_ip: number }[]>`
      SELECT count(*) FILTER (WHERE email = ${em})::int AS by_email,
             count(*) FILTER (WHERE ip = ${ip})::int AS by_ip
      FROM login_attempts WHERE NOT success AND created_at > now() - interval '15 minutes'`;
    if (fails.by_email >= MAX_FAILS_PER_EMAIL || fails.by_ip >= MAX_FAILS_PER_IP) {
      return { error: 'Too many wrong attempts. Please wait 15 minutes and try again.', values: stickyValues(fd) };
    }

    const [u] = await db<{ id: string; password_hash: string; status: string; is_platform_admin: boolean }[]>`
      SELECT * FROM auth_find_user(${em})`;
    // Always run the hash check so response time does not reveal whether the email exists.
    const passwordOk = await verifyPassword(password, u?.password_hash ?? DUMMY_HASH);
    await db`INSERT INTO login_attempts (email, ip, success) VALUES (${em}, ${ip}, ${passwordOk && !!u})`;
    if (!u || !passwordOk) return { error: 'Wrong email or password.', values: stickyValues(fd) };
    if (u.status !== 'active') return { error: 'Your account is disabled. Please contact your admin.' };

    const memberships = await withUser(u.id, (tx) => tx<{ tenant_id: string }[]>`
      SELECT tenant_id FROM memberships WHERE user_id = ${u.id} AND status = 'active'`);
    if (!memberships.length && !u.is_platform_admin) {
      return { error: 'Your account has no active access. Please contact your admin.' };
    }

    const tenantId = memberships.length === 1 ? memberships[0].tenant_id : null;
    // Step 2: anyone with MFA on must enter a code; Super Admin / Brand Admin without it must set it up now.
    const [{ on, required }] = await withUser(u.id, (tx) => tx<{ on: boolean; required: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM user_mfa WHERE user_id = ${u.id} AND enabled_at IS NOT NULL) AS on,
             auth_mfa_required(${u.id}) AS required`);
    const mfaPending = on ? 'verify' : required ? 'enrol' : null;
    await startSession(u.id, tenantId, mfaPending);
    await withUser(u.id, (tx) => tx`UPDATE users SET last_login_at = now() WHERE id = ${u.id}`);
    await auditEvent({ tenantId, userId: u.id, action: 'auth.login', entity: 'users', entityId: u.id, data: mfaPending ? { mfa: mfaPending } : undefined });

    if (mfaPending) redirect('/mfa');
    if (tenantId) redirect('/dashboard');
    redirect(memberships.length ? '/select-tenant' : '/platform');
  });
}

const registerSchema = z.object({
  businessName: req('Business name'),
  brandName: req('Brand name'),
  industry: z.enum(['food_cart', 'qsr', 'restaurant', 'retail', 'services', 'other'], 'Choose your business type.'),
  state: optional(60),
  city: optional(60),
  fullName: req('Your name').refine((v) => v.length >= 2, 'Enter your full name.'),
  email,
  phone,
  password: z.string().max(128),
  confirmPassword: z.string(),
}).superRefine((v, ctx) => {
  for (const msg of passwordProblems(v.password, v.email)) ctx.addIssue({ code: 'custom', path: ['password'], message: msg });
  if (v.password !== v.confirmPassword) ctx.addIssue({ code: 'custom', path: ['confirmPassword'], message: 'Passwords do not match.' });
});

export async function registerAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const p = parseForm(registerSchema, fd);
    if (!p.ok) return p.state;
    const d = p.data;
    const { ip } = await requestMeta();

    // Basic abuse limit: 5 sign-ups per IP per hour (recorded in login_attempts under a marker email).
    const [{ n }] = await appDb()<{ n: number }[]>`
      SELECT count(*)::int AS n FROM login_attempts WHERE email = '#register' AND ip = ${ip} AND created_at > now() - interval '1 hour'`;
    if (n >= 5) throw new UserError('Too many sign-ups from this network. Please try again in an hour.');

    // Short brand code for document numbers, e.g. "Iscon Panipuri" → "ISCONPAN". Padded to the 2-char minimum.
    const letters = d.brandName.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    const brandCode = (letters + 'BR').slice(0, Math.min(8, Math.max(2, letters.length)));
    const passwordHash = await hashPassword(d.password);
    const { tenantId, userId } = await withPlatform(null, (tx) => registerTenant(tx, {
      tenantName: d.businessName, brandName: d.brandName, brandCode, industry: d.industry, state: d.state, city: d.city,
      adminName: d.fullName, adminEmail: d.email, adminPhone: d.phone, adminPasswordHash: passwordHash,
    }));
    await appDb()`INSERT INTO login_attempts (email, ip, success) VALUES ('#register', ${ip}, true)`;
    await startSession(userId, tenantId);
    await auditEvent({ tenantId, userId, action: 'tenant.registered', entity: 'tenants', entityId: tenantId });
    redirect('/dashboard?welcome=1');
  });
}

export async function selectTenantAction(fd: FormData) {
  const session = await getSession();
  if (!session) redirect('/login');
  const tenantId = z.uuid().parse(fd.get('tenantId'));
  const [m] = await withUser(session.user.id, (tx) => tx`
    SELECT 1 FROM memberships WHERE user_id = ${session.user.id} AND tenant_id = ${tenantId} AND status = 'active'`);
  if (!m) redirect('/select-tenant');
  await setSessionTenant(tenantId);
  await auditEvent({ tenantId, userId: session.user.id, action: 'auth.switch_tenant', entity: 'tenants', entityId: tenantId });
  redirect('/dashboard');
}

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Enter your current password.'),
  newPassword: z.string().max(128),
  confirmPassword: z.string(),
});

export async function changePasswordAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const session = await getSession();
    if (!session) redirect('/login');
    const p = parseForm(changePasswordSchema, fd);
    if (!p.ok) return p.state;
    const rl = await hit(`password:user:${session.user.id}`, 5, 900);
    if (!rl.ok) throw new UserError(`Too many tries. Please wait ${waitText(rl.retryAfter)}.`);
    const { currentPassword, newPassword, confirmPassword } = p.data;
    const problems = passwordProblems(newPassword, session.user.email);
    if (newPassword === currentPassword) problems.push('New password must be different from the current one.');
    if (problems.length) return { fieldErrors: { newPassword: problems } };
    if (newPassword !== confirmPassword) return { fieldErrors: { confirmPassword: ['Passwords do not match.'] } };

    const hash = await hashPassword(newPassword);
    await withUser(session.user.id, async (tx) => {
      const [u] = await tx<{ password_hash: string }[]>`SELECT * FROM auth_find_user(${session.user.email})`;
      if (!u || !(await verifyPassword(currentPassword, u.password_hash))) throw new UserError('Current password is wrong.');
      await tx`UPDATE users SET password_hash = ${hash}, must_change_password = false, password_changed_at = now() WHERE id = ${session.user.id}`;
      // Sign out every other device.
      await tx`UPDATE sessions SET revoked_at = now() WHERE user_id = ${session.user.id} AND id <> ${session.id} AND revoked_at IS NULL`;
    });
    await auditEvent({ tenantId: session.tenantId, userId: session.user.id, action: 'auth.password_changed', entity: 'users', entityId: session.user.id });
    if (session.user.mustChangePassword) redirect(session.tenantId ? '/dashboard' : '/');
    return { ok: 'Password changed. Other devices have been logged out.' };
  });
}

export async function logoutAction() {
  const session = await getSession();
  if (session) await auditEvent({ tenantId: session.tenantId, userId: session.user.id, action: 'auth.logout', entity: 'users', entityId: session.user.id });
  await endSession();
  redirect('/login');
}

export async function logoutAllDevicesAction() {
  const session = await getSession();
  if (!session) redirect('/login');
  await appDb()`UPDATE sessions SET revoked_at = now() WHERE user_id = ${session.user.id} AND revoked_at IS NULL`;
  await auditEvent({ tenantId: session.tenantId, userId: session.user.id, action: 'auth.logout_all', entity: 'users', entityId: session.user.id });
  await endSession();
  redirect('/login');
}
