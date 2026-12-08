import type { Metadata } from 'next';
import { FilterBar, ResponsiveList, morePage, type ListRow, type ListView } from '@/components/list';
import { Badge, BackLink, PageHeader, fmtDateTime, inr } from '@/components/ui';
import { LIST_SIZE, afterOf } from '@/lib/paging';
import { withTenant, type Tx } from '@/lib/db';
import { MOVEMENT_LABELS, TYPE_TONE, myLocations } from '@/lib/inventory';
import type { T } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';
import { allowReadOnly, requireTenant, type TenantContext } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('stock.history.title') };
}

type SP = Record<string, string | undefined>;

const filters = (sp: SP) => ({ q: (sp.q ?? '').trim(), type: sp.type ?? '', loc: sp.loc ?? '' });

/** One page of stock entries at the user's places (LIMIT LIST_SIZE + 1), after the `after` cursor when given. */
function listRows(tx: Tx, ids: string[], sp: SP) {
  const { q, type, loc } = filters(sp);
  const like = `%${q}%`;
  const after = afterOf(sp);
  return tx`
      SELECT count(*) OVER() AS total_count, m.id, m.number, m.movement_type, m.reason, m.reference, m.created_at, u.full_name AS by,
             coalesce(fw.name, fo.name) AS from_name, coalesce(tw.name, tou.name) AS to_name,
             (SELECT count(DISTINCT l.product_id)::int FROM stock_ledger l WHERE l.movement_id = m.id) AS items,
             (SELECT coalesce(sum(abs(l.value)), 0) FROM stock_ledger l WHERE l.movement_id = m.id
               AND (m.movement_type <> 'transfer' OR l.qty > 0)) AS value,
             EXISTS (SELECT 1 FROM stock_movements r WHERE r.reverses_movement_id = m.id) AS reversed
      FROM stock_movements m LEFT JOIN users u ON u.id = m.created_by
      LEFT JOIN warehouses fw ON m.from_type = 'warehouse' AND fw.id = m.from_id LEFT JOIN outlets fo ON m.from_type = 'outlet' AND fo.id = m.from_id
      LEFT JOIN warehouses tw ON m.to_type = 'warehouse' AND tw.id = m.to_id LEFT JOIN outlets tou ON m.to_type = 'outlet' AND tou.id = m.to_id
      WHERE (m.from_id = ANY(${ids}::uuid[]) OR m.to_id = ANY(${ids}::uuid[]))
        AND (${type}::text = '' OR m.movement_type = ${type}::text)
        AND (${loc}::text = '' OR m.from_id::text = split_part(${loc}::text, ':', 2) OR m.to_id::text = split_part(${loc}::text, ':', 2))
        AND (${q}::text = '' OR m.number ILIKE ${like} OR m.reference ILIKE ${like} OR m.notes ILIKE ${like})
        AND (${after}::uuid IS NULL OR (m.created_at, m.number, m.id) < (SELECT x.created_at, x.number, x.id FROM stock_movements x WHERE x.id = ${after}))
      ORDER BY m.created_at DESC, m.number DESC, m.id DESC LIMIT ${LIST_SIZE + 1}`;
}

const place = (r: ListRow) => r.movement_type === 'transfer' ? `${r.from_name} → ${r.to_name}` : r.to_name ?? r.from_name;
const label = (t: T, type: string) => t.dyn(`movement.${type}`, MOVEMENT_LABELS[type] ?? type);
const view = (t: T): ListView<ListRow> => ({
  href: (r) => `/stock/movements/${r.id}`,
  mobileRow: (r) => ({ title: <>{label(t, r.movement_type)} <span className="font-mono text-sm font-normal text-muted">{r.number}</span></>,
    sub: `${place(r)} · ${fmtDateTime(r.created_at, t.locale)}`,
    value: inr(r.value), badge: r.reversed ? <Badge tone="gray">{t('stock.reversed')}</Badge> : <Badge tone={TYPE_TONE[r.movement_type]}>{r.items === 1 ? t('stock.itemsOne') : t('stock.items', { count: r.items })}</Badge> }),
  columns: [
    { label: t('stock.col.entry'), primary: true, cell: (r) => <><span className="font-mono">{r.number}</span> · {label(t, r.movement_type)}</> },
    { label: t('stock.col.place'), cell: place },
    { label: t('stock.col.items'), align: 'right', cell: (r) => r.items },
    { label: t('stock.col.value'), align: 'right', cell: (r) => inr(r.value) },
    { label: t('stock.col.reason'), hideOnMobile: true, cell: (r) => (r.reason ? t.dyn(`stock.reason.${r.reason}`, r.reason) : r.reference ?? '—') },
    { label: t('stock.col.when'), cell: (r) => `${fmtDateTime(r.created_at, t.locale)} · ${r.by ?? t('common.system')}` },
    { label: t('stock.col.type'), badge: true, cell: (r) => r.reversed ? <Badge tone="gray">{t('stock.reversed')}</Badge> : <Badge tone={TYPE_TONE[r.movement_type]}>{label(t, r.movement_type)}</Badge> },
  ],
});

const myIds = async (tx: Tx, ctx: TenantContext) => (await myLocations(tx, ctx)).map((l) => l.id);

/** Infinite scroll: the next page with the same filters, at the same places. */
async function more(sp: SP, after: string) {
  'use server';
  allowReadOnly();
  const ctx = await requireTenant('inventory.view');
  return morePage(await withTenant(ctx, async (tx) => listRows(tx, await myIds(tx, ctx), { ...sp, after })), view(await getT()));
}

export default async function MovementsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await requireTenant('inventory.view');
  const sp = { ...await searchParams };
  const { q, type, loc } = filters(sp);
  const t = await getT();
  const data = await withTenant(ctx, async (tx) => {
    const locs = await myLocations(tx, ctx);
    const rows = await listRows(tx, locs.map((l) => l.id), sp);
    return { locs, rows };
  });
  return (
    <>
      <PageHeader back={<BackLink href="/stock">{t('nav:/stock')}</BackLink>} title={t('stock.history.title')} icon="ledger" subtitle={t('stock.history.subtitle')} />
      <FilterBar q={q} placeholder={t('stock.history.search')} selects={[
        { name: 'type', label: t('stock.col.type'), value: type, options: [{ value: '', label: t('stock.history.allTypes') }, ...Object.keys(MOVEMENT_LABELS).map((value) => ({ value, label: label(t, value) }))] },
        { name: 'loc', label: t('stock.col.location'), value: loc, options: [{ value: '', label: t('stock.history.allPlaces') }, ...data.locs.map((l) => ({ value: l.key, label: l.name }))] },
      ]} />
      <ResponsiveList rows={data.rows} {...view(t)} emptyIcon="ledger" empty={t('stock.history.empty')} more={{ noun: t('stock.history.noun'), load: more.bind(null, sp) }} />
    </>
  );
}
