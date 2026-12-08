// Current user and active business. Cookie session auth.
import { getSession, getTenantContext } from '@/lib/session';

export async function GET() {
  const session = await getSession();
  if (!session) return Response.json({ error: 'unauthenticated' }, { status: 401 });
  const ctx = await getTenantContext();
  return Response.json({
    user: { id: session.user.id, email: session.user.email, fullName: session.user.fullName, isPlatformAdmin: session.user.isPlatformAdmin },
    tenant: ctx ? { id: ctx.tenantId, name: ctx.tenant.name, status: ctx.tenant.status } : null,
    role: ctx ? { name: ctx.role.name, code: ctx.role.code } : null,
    permissions: ctx?.permissions ?? [],
    subscription: ctx?.subscription ? { plan: ctx.subscription.planCode, status: ctx.subscription.status } : null,
  });
}
