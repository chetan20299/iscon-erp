// In-app notifications: shown to everyone holding the notification's audience permission and, for an
// outlet's notification, only if that outlet is in their scope. Read state is per user.
import { withTenant, type Tx } from './db';
import { outletScope } from './scope';
import type { TenantContext } from './session';

/** WHERE fragment for notifications (alias n) this user may see. */
export const visibleTo = (tx: Tx, ctx: TenantContext) => tx`
  (n.user_id = ${ctx.userId} OR (n.user_id IS NULL AND n.audience = ANY(${ctx.permissions as string[]}::text[])
  AND (n.outlet_id IS NULL OR EXISTS (SELECT 1 FROM outlets o WHERE o.id = n.outlet_id AND ${outletScope(tx, ctx)}))))`;

export async function unreadCount(ctx: TenantContext): Promise<number> {
  try {
    const [r] = await withTenant(ctx, (tx) => tx<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications n
      WHERE ${visibleTo(tx, ctx)} AND n.created_at > now() - interval '30 days'
        AND NOT EXISTS (SELECT 1 FROM notification_reads r WHERE r.notification_id = n.id AND r.user_id = ${ctx.userId})`);
    return r.n;
  } catch {
    return 0; // the bell must never break a page
  }
}
