import type { Metadata } from 'next';
import { FilterBar, ResponsiveList, morePage, type ListRow, type ListView } from '@/components/list';
import { Badge, LinkButton, PageHeader } from '@/components/ui';
import { LIST_SIZE, afterOf } from '@/lib/paging';
import { withTenant, type Tx } from '@/lib/db';
import type { T } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';
import { VENDOR_CATEGORIES, statusLabel, statusTone, vendorCategoryLabel } from '@/lib/labels';
import { can } from '@/lib/permissions';
import { allowReadOnly, requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('nav:/vendors') };
}

type SP = Record<string, string | undefined>;

const filters = (sp: SP) => ({ q: (sp.q ?? '').trim(), category: sp.category ?? '', status: sp.status ?? 'active' });

/** One page of vendors (LIMIT LIST_SIZE + 1), after the `after` cursor when given. */
function listRows(tx: Tx, sp: SP) {
  const { q, category, status } = filters(sp);
  const like = `%${q}%`;
  const after = afterOf(sp);
  return tx`
    SELECT count(*) OVER() AS total_count, v.id, v.code, v.name, v.category, v.contact_person, v.mobile, v.city, v.gstin, v.payment_terms_days, v.status,
           (SELECT count(*) FROM vendor_products vp WHERE vp.vendor_id = v.id AND vp.status = 'active')::int AS products
    FROM vendors v
    WHERE (${status}::text = 'all' OR v.status = ${status}::text)
      AND (${category}::text = '' OR v.category = ${category}::text)
      AND (${q}::text = '' OR v.name ILIKE ${like} OR v.code ILIKE ${like} OR v.mobile ILIKE ${like} OR v.gstin ILIKE ${like})
      AND (${after}::uuid IS NULL OR (v.name, v.id) > (SELECT x.name, x.id FROM vendors x WHERE x.id = ${after}))
    ORDER BY v.name, v.id LIMIT ${LIST_SIZE + 1}`;
}

const view = (t: T): ListView<ListRow> => ({
  href: (r) => `/vendors/${r.id}`,
  columns: [
    { label: t('master.col.vendor'), primary: true, cell: (r) => r.name },
    { label: t('master.f.code'), cell: (r) => <span className="font-mono text-sm">{r.code}</span> },
    { label: t('master.f.category'), cell: (r) => r.category ? vendorCategoryLabel(r.category, t) : '—' },
    { label: t('master.col.contact'), cell: (r) => [r.contact_person, r.mobile].filter(Boolean).join(' · ') || '—' },
    { label: t('master.col.city'), cell: (r) => r.city ?? '—' },
    { label: t('master.col.credit'), cell: (r) => r.payment_terms_days ? t('master.days', { days: r.payment_terms_days }) : t('master.v.onDelivery') },
    { label: t('master.tab.products'), align: 'right', cell: (r) => r.products },
    { label: t('common.status'), badge: true, cell: (r) => <Badge tone={statusTone(r.status)}>{statusLabel(r.status, t)}</Badge> },
  ],
});

/** Infinite scroll: the next page with the same filters. */
async function more(sp: SP, after: string) {
  'use server';
  allowReadOnly();
  const ctx = await requireTenant('vendors.view', 'vendors');
  return morePage(await withTenant(ctx, (tx) => listRows(tx, { ...sp, after })), view(await getT()));
}

export default async function VendorsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await requireTenant('vendors.view', 'vendors');
  const sp = { ...await searchParams };
  const { q, category, status } = filters(sp);
  const rows = await withTenant(ctx, (tx) => listRows(tx, sp));
  const t = await getT();
  return (
    <>
      <PageHeader title={t('nav:/vendors')} subtitle={t('master.vendors.subtitle')}
        action={can(ctx.permissions, 'vendors.manage') && <LinkButton href="/vendors/new">{t('master.vendors.add')}</LinkButton>} />
      <FilterBar q={q} placeholder={t('master.vendors.search')} selects={[
        { name: 'category', label: t('master.f.category'), value: category, options: [{ value: '', label: t('master.allCategories') }, ...VENDOR_CATEGORIES.map((c) => ({ value: c, label: vendorCategoryLabel(c, t) }))] },
        { name: 'status', label: t('common.status'), value: status, options: [{ value: 'active', label: t('master.status.active') }, { value: 'inactive', label: t('master.status.inactive') }, { value: 'blocked', label: t('master.status.blocked') }, { value: 'all', label: t('common.all') }] },
      ]} />
      <ResponsiveList rows={rows} {...view(t)} empty={t('master.vendors.empty')} more={{ noun: t('master.noun.vendors'), load: more.bind(null, sp) }} />
    </>
  );
}
