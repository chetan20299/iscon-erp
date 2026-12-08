import type { Metadata } from 'next';
import Link from 'next/link';
import { ResponsiveList, morePage, type ListRow, type ListView } from '@/components/list';
import { LinkButton, PageHeader, inr } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { LIST_SIZE, afterOf } from '@/lib/paging';
import type { T } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';
import { can } from '@/lib/permissions';
import { allowReadOnly, requireTenant, type TenantContext } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('master.fo.title') };
}

type SP = Record<string, string | undefined>;

const guard = () => requireTenant('outlets.manage');

/** One page of franchise owners (LIMIT LIST_SIZE + 1) by name, after the `after` cursor when given. */
function listRows(ctx: TenantContext, sp: SP) {
  const after = afterOf(sp);
  return withTenant(ctx, (tx) => tx`
    SELECT count(*) OVER() AS total_count, m.id, m.user_id, m.status, u.full_name, u.phone, u.email,
           coalesce(array_agg(o.name ORDER BY o.name) FILTER (WHERE o.id IS NOT NULL), '{}') AS outlets,
           (SELECT coalesce(sum(b.outstanding), 0) FROM franchise_invoices i JOIN franchise_invoice_balances b ON b.invoice_id = i.id
              JOIN outlets ox ON ox.id = i.outlet_id WHERE ox.franchise_owner_id = m.user_id AND i.status = 'open') AS dues,
           (SELECT count(*)::int FROM franchise_orders f JOIN outlets ox ON ox.id = f.outlet_id
              WHERE ox.franchise_owner_id = m.user_id AND f.status IN ('submitted','approved','dispatched')) AS open_orders
    FROM memberships m JOIN users u ON u.id = m.user_id JOIN roles r ON r.id = m.role_id
    LEFT JOIN outlets o ON o.franchise_owner_id = m.user_id AND o.status <> 'closed'
    WHERE r.code = 'franchise_owner'
      AND (${after}::uuid IS NULL OR (u.full_name, m.id) > (SELECT xu.full_name, x.id FROM memberships x JOIN users xu ON xu.id = x.user_id WHERE x.id = ${after}))
    GROUP BY m.id, u.full_name, u.phone, u.email ORDER BY u.full_name, m.id LIMIT ${LIST_SIZE + 1}`);
}

const view = (ctx: TenantContext, t: T): ListView<ListRow> => ({
  href: (r) => `/users/${r.id}`,
  columns: [
    { label: t('master.col.owner'), primary: true, cell: (r) => r.full_name },
    { label: t('master.col.contact'), cell: (r) => r.phone ?? r.email },
    { label: t('master.col.outlets'), cell: (r) => r.outlets.length ? r.outlets.join(', ') : <span className="text-muted">{t('master.fo.noneYet')}</span> },
    { label: t('master.col.openOrders'), align: 'right', cell: (r) => r.open_orders || '—' },
    ...(can(ctx.permissions, 'payments.view') ? [{ label: t('master.col.dues'), align: 'right' as const, cell: (r: ListRow) => Number(r.dues) ? <strong>{inr(r.dues)}</strong> : '—' }] : []),
    { label: t('master.col.addOutlet'), hideOnMobile: true, cell: (r) => can(ctx.permissions, 'outlets.manage') && <Link href={`/outlets/new?owner=${r.user_id}`} className="text-brand-700 underline">{t('master.fo.plusOutlet')}</Link> },
  ],
});

/** Infinite scroll: the next page of owners. */
async function more(sp: SP, after: string) {
  'use server';
  allowReadOnly();
  const ctx = await guard();
  return morePage(await listRows(ctx, { ...sp, after }), view(ctx, await getT()));
}

export default async function FranchiseOwnersPage({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await guard();
  const sp = { ...await searchParams };
  const rows = await listRows(ctx, sp);
  const t = await getT();
  return (
    <>
      <PageHeader title={t('master.fo.title')} subtitle={t('master.fo.subtitle')}
        action={can(ctx.permissions, 'users.manage') && <LinkButton href="/users/new?role=franchise_owner">{t('master.fo.add')}</LinkButton>} />
      <ResponsiveList rows={rows} {...view(ctx, t)} empty={t('master.fo.empty')}
        more={{ noun: t('master.noun.franchiseOwners'), load: more.bind(null, sp) }} />
    </>
  );
}
