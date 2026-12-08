import type { Metadata } from 'next';
import { FilterBar, ResponsiveList, morePage, type ListRow, type ListView } from '@/components/list';
import { Badge, LinkButton, PageHeader } from '@/components/ui';
import { LIST_SIZE, afterOf, totalOf } from '@/lib/paging';
import { withTenant, type Tx } from '@/lib/db';
import type { T } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';
import { OUTLET_TYPES, opts, outletTypeLabel, statusLabel, statusTone } from '@/lib/labels';
import { can } from '@/lib/permissions';
import { outletScope } from '@/lib/scope';
import { allowReadOnly, requireTenant, type TenantContext } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('nav:/outlets') };
}

type SP = Record<string, string | undefined>;

const filters = (sp: SP) => ({ q: (sp.q ?? '').trim(), type: sp.type ?? '', status: sp.status ?? 'active' });

/** One page of outlets in the user's scope (LIMIT LIST_SIZE + 1), after the `after` cursor when given. */
function listRows(tx: Tx, ctx: TenantContext, sp: SP) {
  const { q, type, status } = filters(sp);
  const like = `%${q}%`;
  const after = afterOf(sp);
  return tx`
    SELECT count(*) OVER() AS total_count, o.id, o.code, o.name, o.outlet_type, o.ownership, o.locality, o.city, o.status, u.full_name AS owner, w.name AS warehouse
    FROM outlets o LEFT JOIN users u ON u.id = o.franchise_owner_id LEFT JOIN warehouses w ON w.id = o.supply_warehouse_id
    WHERE ${outletScope(tx, ctx)}
      AND (${status}::text = 'all' OR o.status = ${status}::text)
      AND (${type}::text = '' OR o.outlet_type = ${type}::text)
      AND (${q}::text = '' OR o.name ILIKE ${like} OR o.code ILIKE ${like} OR o.locality ILIKE ${like} OR o.city ILIKE ${like} OR u.full_name ILIKE ${like})
      AND (${after}::uuid IS NULL OR (o.name, o.id) > (SELECT x.name, x.id FROM outlets x WHERE x.id = ${after}))
    ORDER BY o.name, o.id LIMIT ${LIST_SIZE + 1}`;
}

const view = (t: T): ListView<ListRow> => ({
  href: (r) => `/outlets/${r.id}`,
  columns: [
    { label: t('master.col.outlet'), primary: true, cell: (r) => r.name },
    { label: t('master.f.code'), cell: (r) => <span className="font-mono text-sm">{r.code}</span> },
    { label: t('master.f.type'), cell: (r) => outletTypeLabel(r.outlet_type, t) },
    { label: t('master.col.area'), cell: (r) => [r.locality, r.city].filter(Boolean).join(', ') || '—' },
    { label: t('master.col.owner'), cell: (r) => r.ownership === 'company' ? t('master.o.companyShort') : r.owner ?? t('master.o.ownerNotAssigned') },
    { label: t('master.col.suppliedFrom'), cell: (r) => r.warehouse ?? '—' },
    { label: t('common.status'), badge: true, cell: (r) => <Badge tone={statusTone(r.status)}>{statusLabel(r.status, t)}</Badge> },
  ],
});

/** Infinite scroll: the next page with the same filters and scope. */
async function more(sp: SP, after: string) {
  'use server';
  allowReadOnly();
  const ctx = await requireTenant('outlets.view');
  return morePage(await withTenant(ctx, (tx) => listRows(tx, ctx, { ...sp, after })), view(await getT()));
}

export default async function OutletsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await requireTenant('outlets.view');
  const sp = { ...await searchParams };
  const { q, type, status } = filters(sp);
  const rows = await withTenant(ctx, (tx) => listRows(tx, ctx, sp));
  const t = await getT();
  const scoped = ctx.role.code === 'franchise_owner' || ctx.scope.outletIds.length > 0;
  return (
    <>
      <PageHeader title={scoped ? t('master.o.my') : t('nav:/outlets')} subtitle={totalOf(rows) === 1 ? t('master.o.countOne') : t('master.o.count', { count: totalOf(rows) })}
        action={can(ctx.permissions, 'outlets.manage') && <LinkButton href="/outlets/new">{t('master.o.add')}</LinkButton>} />
      <FilterBar q={q} placeholder={t('master.o.search')} selects={[
        { name: 'type', label: t('master.f.type'), value: type, options: [{ value: '', label: t('master.allTypes') }, ...opts(OUTLET_TYPES, t, 'master.outletType')] },
        { name: 'status', label: t('common.status'), value: status, options: [{ value: 'active', label: t('master.status.active') }, { value: 'inactive', label: t('master.status.inactive') }, { value: 'closed', label: t('master.status.closed') }, { value: 'all', label: t('common.all') }] },
      ]} />
      <ResponsiveList rows={rows} {...view(t)} empty={t(scoped ? 'master.o.emptyScoped' : 'master.o.empty')}
        more={{ noun: t('master.noun.outlets'), load: more.bind(null, sp) }} />
    </>
  );
}
