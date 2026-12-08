import type { Metadata } from 'next';
import { ResponsiveList, morePage, type ListRow, type ListView } from '@/components/list';
import { Badge, LinkButton, PageHeader } from '@/components/ui';
import { withTenant, type Tx } from '@/lib/db';
import { LIST_SIZE, afterOf } from '@/lib/paging';
import { statusLabel, statusTone } from '@/lib/labels';
import { can } from '@/lib/permissions';
import { warehouseScope } from '@/lib/scope';
import type { T } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';
import { allowReadOnly, requireTenant, type TenantContext } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('stock.wh.title') };
}

type SP = Record<string, string | undefined>;

/** One page of warehouses in the user's scope (LIMIT LIST_SIZE + 1), after the `after` cursor when given. */
function listRows(tx: Tx, ctx: TenantContext, sp: SP) {
  const after = afterOf(sp);
  return tx`
    SELECT count(*) OVER() AS total_count, count(*) FILTER (WHERE w.status = 'active') OVER () AS active_count,
           w.id, w.code, w.name, w.city, w.status, u.full_name AS manager,
           (SELECT count(*) FROM warehouse_bins b WHERE b.warehouse_id = w.id AND b.status = 'active')::int AS bins,
           (SELECT count(*) FROM outlets o WHERE o.supply_warehouse_id = w.id AND o.status = 'active')::int AS outlets
    FROM warehouses w LEFT JOIN users u ON u.id = w.manager_user_id
    WHERE ${warehouseScope(tx, ctx)}
      AND (${after}::uuid IS NULL OR (w.status, w.name, w.id) > (SELECT x.status, x.name, x.id FROM warehouses x WHERE x.id = ${after}))
    ORDER BY w.status, w.name, w.id LIMIT ${LIST_SIZE + 1}`;
}

const view = (t: T): ListView<ListRow> => ({
  href: (r) => `/warehouses/${r.id}`,
  columns: [
    { label: t('stock.wh.col.warehouse'), primary: true, cell: (r) => r.name },
    { label: t('stock.wh.col.code'), cell: (r) => <span className="font-mono text-sm">{r.code}</span> },
    { label: t('stock.wh.col.city'), cell: (r) => r.city ?? '—' },
    { label: t('stock.wh.col.manager'), cell: (r) => r.manager ?? t('stock.wh.notAssigned') },
    { label: t('stock.wh.col.bins'), align: 'right', cell: (r) => r.bins },
    { label: t('stock.wh.col.supplies'), align: 'right', cell: (r) => r.outlets },
    { label: t('common.status'), badge: true, cell: (r) => <Badge tone={statusTone(r.status)}>{t.dyn(`common.${r.status}`, statusLabel(r.status))}</Badge> },
  ],
});

/** Infinite scroll: the next page within the same scope. */
async function more(sp: SP, after: string) {
  'use server';
  allowReadOnly();
  const ctx = await requireTenant('inventory.move');
  return morePage(await withTenant(ctx, (tx) => listRows(tx, ctx, { ...sp, after })), view(await getT()));
}

export default async function WarehousesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await requireTenant('inventory.move');
  const sp = { ...await searchParams };
  const rows = await withTenant(ctx, (tx) => listRows(tx, ctx, sp));
  const limit = ctx.subscription?.limits.max_warehouses;
  const t = await getT();
  return (
    <>
      <PageHeader title={t('stock.wh.title')} subtitle={limit != null ? t('stock.wh.ofAllowed', { count: Number(rows[0]?.active_count ?? 0), limit }) : t('stock.wh.subtitle')}
        action={can(ctx.permissions, 'warehouses.manage') && <LinkButton href="/warehouses/new">{t('stock.wh.add')}</LinkButton>} />
      <ResponsiveList rows={rows} {...view(t)} empty={t('stock.wh.empty')} more={{ noun: t('stock.wh.noun'), load: more.bind(null, sp) }} />
    </>
  );
}
