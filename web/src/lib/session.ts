// Sessions: opaque random token in an httpOnly cookie; only its SHA-256 is stored in the database.
// Absolute lifetime 7 days, idle timeout 24 hours, revocable per device or all at once.
import { createHash, randomBytes } from 'node:crypto';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import type postgres from 'postgres';
import { appDb, withTenant, withUser } from './db';
import { ALL_PERMISSIONS, can, type Permission } from './permissions';
import { hasFeature, type Feature, type Limits } from './plans';

export const SESSION_COOKIE = 'erp_session';
const ABSOLUTE_DAYS = 7;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export async function requestMeta() {
  const h = await headers();
  return {
    ip: h.get('x-forwarded-for')?.split(',')[0].trim() || h.get('x-real-ip') || null,
    userAgent: h.get('user-agent')?.slice(0, 300) || null,
  };
}

async function currentSessionId() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return token ? sha256(token) : null;
}

/** mfaPending: the session is unusable (getSession() = null) until /mfa completes that step. */
export async function startSession(userId: string, tenantId: string | null, mfaPending: MfaPending | null = null) {
  const token = randomBytes(32).toString('base64url');
  const { ip, userAgent } = await requestMeta();
  await appDb()`
    INSERT INTO sessions (id, user_id, tenant_id, ip, user_agent, expires_at, mfa_pending)
    VALUES (${sha256(token)}, ${userId}, ${tenantId}, ${ip}, ${userAgent}, now() + make_interval(days => ${ABSOLUTE_DAYS}), ${mfaPending})`;
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: ABSOLUTE_DAYS * 86400,
  });
}

export async function endSession() {
  const id = await currentSessionId();
  if (id) await appDb()`UPDATE sessions SET revoked_at = now() WHERE id = ${id} AND revoked_at IS NULL`;
  (await cookies()).delete(SESSION_COOKIE);
}

export async function setSessionTenant(tenantId: string) {
  const id = await currentSessionId();
  if (id) await appDb()`UPDATE sessions SET tenant_id = ${tenantId} WHERE id = ${id}`;
}

export type SessionUser = {
  id: string; email: string; fullName: string; isPlatformAdmin: boolean; mustChangePassword: boolean; language: string;
};
export type Session = { id: string; user: SessionUser; tenantId: string | null };
export type MfaPending = 'verify' | 'enrol';

/** The signed-in user, or null. Null too while two-step login is unfinished. Cached for one request. */
export const getSession = cache(async (): Promise<Session | null> => {
  const s = await loadSession();
  return s && !s.mfaPending ? s : null;
});

/** A session that has passed the password but still owes two-step login (only for the /mfa screen). */
export const getMfaPendingSession = cache(async () => {
  const s = await loadSession();
  return s?.mfaPending ? (s as Session & { mfaPending: MfaPending }) : null;
});

/** Swaps a session that finished two-step login for a fresh one (new token: no session fixation). */
export async function completeMfa(s: Session) {
  await appDb()`UPDATE sessions SET revoked_at = now() WHERE id = ${s.id} AND revoked_at IS NULL`;
  await startSession(s.user.id, s.tenantId);
}

const loadSession = cache(async (): Promise<(Session & { mfaPending: MfaPending | null }) | null> => {
  const id = await currentSessionId();
  if (!id) return null;
  return withUser(null, async (tx) => {
    const [s] = await tx<{ user_id: string; tenant_id: string | null; stale: boolean; mfa_pending: MfaPending | null }[]>`
      SELECT user_id, tenant_id, mfa_pending, last_seen_at < now() - interval '5 minutes' AS stale
      FROM sessions
      WHERE id = ${id} AND revoked_at IS NULL AND expires_at > now() AND last_seen_at > now() - interval '24 hours'
        AND (mfa_pending IS NULL OR created_at > now() - interval '10 minutes')`; // step 2 must follow within 10 minutes
    if (!s) return null;
    await tx`SELECT set_config('app.user_id', ${s.user_id}, true)`;
    const [u] = await tx`
      SELECT id, email, full_name, is_platform_admin, must_change_password, preferred_language, status
      FROM users WHERE id = ${s.user_id}`;
    if (!u || u.status !== 'active') return null;
    if (s.stale) await tx`UPDATE sessions SET last_seen_at = now() WHERE id = ${id}`;
    return {
      id,
      tenantId: s.tenant_id,
      mfaPending: s.mfa_pending,
      user: {
        id: u.id, email: u.email, fullName: u.full_name, isPlatformAdmin: u.is_platform_admin,
        mustChangePassword: u.must_change_password, language: u.preferred_language,
      },
    };
  });
});

export type TenantContext = {
  tenantId: string;
  userId: string;
  user: SessionUser;
  tenant: { name: string; status: string; isDemo: boolean };
  role: { id: string; name: string; code: string | null; outletOnly?: boolean };
  membershipStatus: string;
  permissions: string[];
  scope: { brandId: string | null; outletIds: string[]; warehouseIds: string[] };
  subscription: {
    status: string; planName: string; planCode: string; trialEndsAt: Date | null; trialDaysLeft: number | null; periodEnd: Date;
    limits: Limits; features: string[]; graceEndsAt: Date | null;
  } | null;
  /** Subscription suspended or missing: pages still open, but server actions (except billing) are refused. */
  readOnly?: boolean;
};

export const getTenantContext = cache(async (): Promise<TenantContext | null> => {
  const session = await getSession();
  if (!session?.tenantId) return null;
  const ctx = { tenantId: session.tenantId, userId: session.user.id };
  return withTenant(ctx, async (tx) => {
    const [m] = await tx`
      SELECT m.status, m.brand_id, m.outlet_ids, m.warehouse_ids,
             r.id AS role_id, r.name AS role_name, r.code AS role_code, r.outlet_only, r.permissions,
             t.name AS tenant_name, t.status AS tenant_status, t.is_demo
      FROM memberships m
      JOIN roles r ON r.id = m.role_id
      JOIN tenants t ON t.id = m.tenant_id
      WHERE m.user_id = ${ctx.userId} AND m.tenant_id = ${ctx.tenantId}`;
    if (!m) return null;
    const [sub] = await tx`
      SELECT s.status, s.trial_ends_at, s.current_period_end, s.grace_ends_at, p.name, p.code, p.limits, p.features,
             ceil(extract(epoch FROM s.trial_ends_at - now()) / 86400)::int AS trial_days_left
      FROM subscriptions s JOIN subscription_plans p ON p.id = s.plan_id
      WHERE s.status IN ('trialing','active','past_due','grace','suspended')
      ORDER BY s.created_at DESC LIMIT 1`;
    return {
      ...ctx,
      user: session.user,
      tenant: { name: m.tenant_name, status: m.tenant_status, isDemo: m.is_demo },
      role: { id: m.role_id, name: m.role_name, code: m.role_code, outletOnly: m.outlet_only },
      membershipStatus: m.status,
      // Brand Admin always holds every permission, including ones added in later releases.
      permissions: m.role_code === 'brand_admin' ? [...ALL_PERMISSIONS] : m.permissions,
      scope: { brandId: m.brand_id, outletIds: m.outlet_ids, warehouseIds: m.warehouse_ids },
      subscription: sub
        ? { status: sub.status, planName: sub.name, planCode: sub.code, trialEndsAt: sub.trial_ends_at, trialDaysLeft: sub.trial_days_left,
            periodEnd: sub.current_period_end, limits: sub.limits, features: sub.features, graceEndsAt: sub.grace_ends_at }
        : null,
      readOnly: !sub || sub.status === 'suspended',
    };
  });
});

/** Same test Next uses to route a POST to a server action (fetch header, or a no-JS form post). */
async function isServerAction() {
  const h = await headers();
  const type = h.get('content-type') ?? '';
  return h.has('next-action') || type.startsWith('multipart/form-data') || type === 'application/x-www-form-urlencoded';
}

// Read-only server actions (infinite-scroll "load more") call allowReadOnly() first, so a read-only (suspended plan)
// tenant can still browse its lists. Per request: React cache is scoped to one request or action call.
const readFlag = cache(() => ({ ok: false }));
export const allowReadOnly = () => { readFlag().ok = true; };

/** Gate for every tenant page and server action. Redirects when the user may not proceed. */
export async function requireTenant(permission?: Permission | readonly Permission[], feature?: Feature): Promise<TenantContext> {
  const session = await getSession();
  if (!session) redirect('/login?expired=1'); // the session ended (also mid-action): log in again, nothing was saved
  if (session.user.mustChangePassword) redirect('/change-password');
  if (!session.tenantId) redirect(session.user.isPlatformAdmin ? '/platform' : '/select-tenant');
  const ctx = await getTenantContext();
  if (!ctx || ctx.membershipStatus !== 'active') redirect('/select-tenant');
  if (ctx.tenant.status !== 'active') redirect('/suspended');
  if (ctx.readOnly && permission !== 'billing.manage' && !readFlag().ok && await isServerAction()) redirect('/billing?readonly=1');
  // A list means "any one of these".
  if (permission && ![permission].flat().some((k) => can(ctx.permissions, k))) redirect('/no-access');
  if (feature && !hasFeature(ctx.subscription?.features, feature)) redirect(`/upgrade?feature=${feature}`);
  return ctx;
}

/** Gate for Super Admin pages and actions. */
export async function requirePlatformAdmin(): Promise<Session> {
  const session = await getSession();
  if (!session) redirect('/login');
  if (session.user.mustChangePassword) redirect('/change-password');
  if (!session.user.isPlatformAdmin) redirect('/no-access');
  return session;
}

/** Records an event (login, logout, password change…) in the audit trail. */
export async function auditEvent(
  e: { tenantId: string | null; userId: string | null; action: string; entity: string; entityId?: string | null; data?: unknown },
) {
  const { ip } = await requestMeta();
  await withUser(e.userId, async (tx) => {
    if (e.tenantId) await tx`SELECT set_config('app.tenant_id', ${e.tenantId}, true)`;
    await tx`
      INSERT INTO audit_logs (tenant_id, user_id, action, entity, entity_id, new_data, ip)
      VALUES (${e.tenantId}, ${e.userId}, ${e.action}, ${e.entity}, ${e.entityId ?? null},
              ${e.data === undefined ? null : tx.json(e.data as postgres.JSONValue)}, ${ip})`;
  });
}
