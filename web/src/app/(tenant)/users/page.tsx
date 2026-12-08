import type { Metadata } from 'next';
import { FilterBar, ResponsiveList, morePage, type ListRow, type ListView } from '@/components/list';
import { Badge, LinkButton, PageHeader, fmtDateTime } from '@/components/ui';
import { LIST_SIZE, afterOf } from '@/lib/paging';
import { withTenant } from '@/lib/db';
import type { T } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';
import { can } from '@/lib/permissions';
import { allowReadOnly, requireTenant, type TenantContext } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('admin.users.title') };
}

type SP = Record<string, string | undefined>;

const guard = () => requireTenant('users.view');

/** One page of staff (LIMIT LIST_SIZE + 1), after the `after` cursor when given. */
function listRows(ctx: TenantContext, sp: SP) {
  const q = (sp.q ?? '').trim();
  const status = sp.status ?? 'active';
  const like = `%${q}%`;
  const after = afterOf(sp);
  return withTenant(ctx, (tx) => tx`
    SELECT count(*) OVER() AS total_count, m.id, m.status, u.full_name, u.email, u.phone, u.last_login_at, r.name AS role
    FROM memberships m JOIN users u ON u.id = m.user_id JOIN roles r ON r.id = m.role_id
    WHERE (${status}::text = 'all' OR m.status = ${status})
      AND (${q}::text = '' OR u.full_name ILIKE ${like} OR u.email ILIKE ${like} OR u.phone ILIKE ${like})
      AND (${after}::uuid IS NULL OR (u.full_name, m.id) > (SELECT xu.full_name, x.id FROM memberships x JOIN users xu ON xu.id = x.user_id WHERE x.id = ${after}))
    ORDER BY u.full_name, m.id LIMIT ${LIST_SIZE + 1}`);
}

const view = (t: T): ListView<ListRow> => {
  const statusBadge = (r: ListRow) => <Badge tone={r.status === 'active' ? 'green' : 'gray'}>{t(r.status === 'active' ? 'admin.status.active' : 'admin.status.disabled')}</Badge>;
  return {
    href: (r) => `/users/${r.id}`,
    mobileRow: (r) => ({ title: r.full_name, sub: `${r.role} · ${r.phone || r.email}`, badge: statusBadge(r) }),
    columns: [
      { label: t('common.name'), primary: true, cell: (r) => r.full_name },
      { label: t('admin.col.role'), cell: (r) => r.role },
      { label: t('admin.col.email'), cell: (r) => r.email },
      { label: t('admin.col.mobile'), cell: (r) => r.phone || '—' },
      { label: t('admin.col.lastLogin'), cell: (r) => r.last_login_at ? fmtDateTime(r.last_login_at, t.locale) : t('admin.users.never') },
      { label: t('common.status'), badge: true, cell: statusBadge },
    ],
  };
};

/** Infinite scroll: the next page with the same search and status. */
async function more(sp: SP, after: string) {
  'use server';
  allowReadOnly();
  const ctx = await guard();
  return morePage(await listRows(ctx, { ...sp, after }), view(await getT()));
}

export default async function UsersPage({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await guard();
  const sp = { ...await searchParams };
  const { q = '', status = 'active' } = sp;
  const rows = await listRows(ctx, sp);
  const t = await getT();

  return (
    <>
      <PageHeader title={t('admin.users.title')} subtitle={t('admin.users.subtitle')} icon="users"
        action={can(ctx.permissions, 'users.manage') && <LinkButton href="/users/new" icon="plus">{t('admin.users.add')}</LinkButton>} />

      <FilterBar q={q} placeholder={t('admin.users.searchPh')} selects={[{ name: 'status', label: t('common.status'), value: status,
        options: [{ value: 'active', label: t('admin.status.active') }, { value: 'disabled', label: t('admin.status.disabled') }, { value: 'all', label: t('common.all') }] }]} />

      <ResponsiveList rows={rows} {...view(t)} emptyIcon="users" empty={t(q ? 'admin.users.noMatch' : 'admin.users.empty')}
        more={{ noun: t('admin.users.noun'), load: more.bind(null, sp) }} />
    </>
  );
}
