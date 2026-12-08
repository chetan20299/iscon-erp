import type { Metadata } from 'next';
import { markNotificationsReadAction } from '@/app/actions/payments';
import { MarkAllRead } from '@/components/purchase-forms';
import { ResponsiveList, morePage, type ListRow, type ListView } from '@/components/list';
import { Badge, PageHeader, cx, fmtDateTime } from '@/components/ui';
import { withTenant } from '@/lib/db';
import type { T } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';
import { visibleTo } from '@/lib/notifications';
import { LIST_SIZE, afterOf } from '@/lib/paging';
import { allowReadOnly, requireTenant, type TenantContext } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('admin.notif.title') };
}

const KIND: Record<string, [string, 'red' | 'amber' | 'blue' | 'green']> = {
  vendor_overdue: ['Overdue', 'red'], vendor_due_today: ['Due today', 'amber'], vendor_upcoming: ['Due soon', 'blue'],
  approval_needed: ['Approval', 'amber'], order_new: ['New order', 'amber'], order_approved: ['Approved', 'green'],
  order_rejected: ['Rejected', 'red'], order_dispatched: ['On the way', 'blue'], order_received: ['Received', 'green'], dues_payment: ['Payment', 'blue'],
  payment_posted: ['Payment', 'green'], payment_rejected: ['Payment', 'red'], payment_bounced: ['Bounced', 'red'],
  expense_pending: ['Approval', 'amber'], expense_approved: ['Approved', 'green'], expense_rejected: ['Rejected', 'red'],
};

type SP = Record<string, string | undefined>;

/** One page of notifications for this user (LIMIT LIST_SIZE + 1), newest first, after the `after` cursor when given. */
function listRows(ctx: TenantContext, sp: SP) {
  const after = afterOf(sp);
  return withTenant(ctx, (tx) => tx`
    SELECT n.*, EXISTS (SELECT 1 FROM notification_reads r WHERE r.notification_id = n.id AND r.user_id = ${ctx.userId}) AS read,
      count(*) OVER () AS total_count
    FROM notifications n WHERE ${visibleTo(tx, ctx)}
      AND (${after}::uuid IS NULL OR (n.created_at, n.id) < (SELECT x.created_at, x.id FROM notifications x WHERE x.id = ${after}))
    ORDER BY n.created_at DESC, n.id DESC LIMIT ${LIST_SIZE + 1}`);
}

const view = (t: T): ListView<ListRow> => {
  const kindBadge = (n: ListRow) => {
    const [label, tone] = KIND[n.kind] ?? ['Update', 'blue'];
    return <Badge tone={tone}>{t.dyn(`admin.notif.kind.${KIND[n.kind] ? n.kind : 'update'}`, label)}</Badge>;
  };
  // Unread ones get a saffron dot and bold title. Titles and bodies are stored text (kept as written).
  const title = (n: ListRow) => (
    <span className="inline-flex items-start gap-2">
      {!n.read && <span className="mt-2 h-2.5 w-2.5 shrink-0 rounded-full bg-saffron-500" aria-label={t('admin.notif.unread')} />}
      <span className={cx('[overflow-wrap:anywhere]', n.read ? 'font-medium' : 'font-bold text-brand-900')}>{n.title}</span>
    </span>
  );
  return {
    href: (n) => n.link || '/notifications',
    mobileRow: (n) => ({ title: title(n), sub: [fmtDateTime(n.created_at, t.locale), n.body].filter(Boolean).join(' · '), badge: kindBadge(n) }),
    columns: [
      { label: t('admin.col.notification'), primary: true, cell: title },
      { label: t('admin.col.details'), cell: (n) => <span className="text-muted">{n.body ?? '—'}</span> },
      { label: t('admin.col.when'), cell: (n) => fmtDateTime(n.created_at, t.locale) },
      { label: t('admin.col.type'), badge: true, cell: kindBadge },
    ],
  };
};

/** Infinite scroll: the next page of the same user's notifications. */
async function more(sp: SP, after: string) {
  'use server';
  allowReadOnly();
  const ctx = await requireTenant();
  return morePage(await listRows(ctx, { ...sp, after }), view(await getT()));
}

export default async function NotificationsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await requireTenant();
  const sp = { ...await searchParams };
  const rows = await listRows(ctx, sp);
  const unread = rows.some((r) => !r.read);
  const t = await getT();
  return (
    <div className="w-full space-y-4">
      <PageHeader title={t('admin.notif.title')} icon="bell" subtitle={t('admin.notif.subtitle')}
        action={unread ? <MarkAllRead action={markNotificationsReadAction} /> : undefined} />
      <ResponsiveList rows={rows} {...view(t)} emptyIcon="bell" empty={t('admin.notif.empty')}
        more={{ noun: t('admin.notif.noun'), load: more.bind(null, sp) }} />
    </div>
  );
}
