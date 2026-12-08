'use server';
import { redirect } from 'next/navigation';
import { withPlatform } from '@/lib/db';
import { DEMO_EMAILS, DEMO_MODE } from '@/lib/demo';
import { auditEvent, endSession, getSession, startSession } from '@/lib/session';

/** One-click login for the demo accounts. Refuses unless DEMO_MODE is on and the account touches only demo businesses. */
export async function demoLoginAction(fd: FormData) {
  const email = String(fd.get('email') ?? '');
  if (!DEMO_MODE || !DEMO_EMAILS.includes(email)) redirect('/login');
  const u = await withPlatform(null, async (tx) => {
    const [u] = await tx<{ id: string; is_platform_admin: boolean; status: string }[]>`
      SELECT id, is_platform_admin, status FROM users WHERE email = ${email}`;
    if (!u || u.status !== 'active') return null;
    const ms = await tx<{ tenant_id: string; is_demo: boolean }[]>`
      SELECT m.tenant_id, t.is_demo FROM memberships m JOIN tenants t ON t.id = m.tenant_id WHERE m.user_id = ${u.id} AND m.status = 'active'`;
    if (ms.some((m) => !m.is_demo)) return null;
    if (u.is_platform_admin) {
      // Super Admin sees every customer, so only allow it when no real customer exists.
      const [{ real }] = await tx<{ real: number }[]>`SELECT count(*)::int AS real FROM tenants WHERE NOT is_demo`;
      return real === 0 ? { ...u, tenantId: null } : null;
    }
    return ms.length === 1 ? { ...u, tenantId: ms[0].tenant_id } : null;
  });
  if (!u) redirect('/login?demo=unavailable');

  if (await getSession()) await endSession();
  await startSession(u.id, u.tenantId);
  await auditEvent({ tenantId: u.tenantId, userId: u.id, action: 'auth.login', entity: 'users', entityId: u.id, data: { demo: true } });
  redirect(u.tenantId ? '/dashboard' : '/platform');
}
