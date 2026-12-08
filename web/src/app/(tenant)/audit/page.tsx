import type { Metadata } from 'next';
import { ResponsiveList, morePage, type ListRow, type ListView } from '@/components/list';
import { Badge, PageHeader, buttonClass, fmtDateTime } from '@/components/ui';
import { describeAudit, entityLabel } from '@/lib/audit-labels';
import { withTenant } from '@/lib/db';
import type { T } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';
import { LIST_SIZE } from '@/lib/paging';
import { allowReadOnly, requireTenant, type TenantContext } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('admin.audit.title') };
}
const ENTITY_FILTER = ['users', 'memberships', 'roles', 'brands', 'products', 'vendors', 'vendor_products', 'warehouses', 'outlets', 'stock_movements', 'stock_batches', 'subscriptions'];
const CAP = 1000; // the total is counted up to here ("1,000+"), so the count stays cheap however long the trail gets

type SP = Record<string, string | undefined>;

const guard = () => requireTenant('audit.view');

/** Which fields changed in an UPDATE (password hashes are never stored). */
function changedFields(o: Record<string, unknown> | null, n: Record<string, unknown> | null) {
  if (!o || !n) return [];
  return Object.keys(n).filter((k) => k !== 'updated_at' && JSON.stringify(o[k]) !== JSON.stringify(n[k]));
}

/** One page of entries (LIMIT LIST_SIZE + 1), newest first. Audit ids are bigint, so the cursor is a number: id < after. */
function listRows(ctx: TenantContext, sp: SP) {
  const after = /^\d{1,18}$/.test(sp.after ?? '') ? sp.after! : null;
  const entity = sp.entity ?? '';
  return withTenant(ctx, (tx) => tx`
    SELECT a.id, a.action, a.entity, a.entity_id, a.old_data, a.new_data, a.ip, a.created_at, u.full_name
    FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
    WHERE (${after}::bigint IS NULL OR a.id < ${after}::bigint) AND (${entity}::text = '' OR a.entity = ${entity}::text)
    ORDER BY a.id DESC LIMIT ${LIST_SIZE + 1}`);
}

const changed = (r: ListRow) => changedFields(r.old_data, r.new_data).join(', ');
const view = (t: T): ListView<ListRow> => {
  const what = (r: ListRow) => <Badge tone={r.action === 'INSERT' ? 'green' : r.action === 'UPDATE' ? 'blue' : 'gray'}>{describeAudit(r.action, r.entity, t)}</Badge>;
  return {
    mobileRow: (r) => ({ title: what(r), sub: [t('admin.audit.byName', { name: r.full_name ?? t('common.system') }), fmtDateTime(r.created_at, t.locale), changed(r) && t('admin.audit.changedList', { fields: changed(r) })].filter(Boolean).join(' · ') }),
    columns: [
      { label: t('admin.col.what'), primary: true, cell: what },
      { label: t('admin.col.when'), cell: (r) => fmtDateTime(r.created_at, t.locale) },
      { label: t('admin.col.by'), cell: (r) => r.full_name ?? t('common.system') },
      { label: t('admin.col.ip'), cell: (r) => r.ip ?? '—' },
      { label: t('admin.col.changed'), cell: (r) => changed(r) || '—' },
    ],
  };
};

/** Infinite scroll: older entries with the same record-type filter. */
async function more(sp: SP, after: string) {
  'use server';
  allowReadOnly();
  const ctx = await guard();
  return morePage(await listRows(ctx, { ...sp, after }), view(await getT()));
}

export default async function AuditPage({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await guard();
  const sp = { ...await searchParams };
  const entity = sp.entity ?? '';
  const [rows, [c]] = await Promise.all([listRows(ctx, sp), withTenant(ctx, (tx) => tx`
    SELECT count(*)::int AS n FROM (SELECT 1 FROM audit_logs a WHERE (${entity}::text = '' OR a.entity = ${entity}::text) LIMIT ${CAP}) t`)]);
  const t = await getT();

  return (
    <>
      <PageHeader title={t('admin.audit.title')} subtitle={t('admin.audit.subtitle')} icon="shield" />
      <form className="mb-4 flex flex-wrap gap-2">
        <select name="entity" defaultValue={entity} aria-label={t('admin.audit.recordType')} className="min-h-12 min-w-0 flex-1 rounded-full border border-stone-300 bg-white px-4 shadow-card outline-none focus:border-brand-500 sm:flex-none">
          <option value="">{t('admin.audit.allRecords')}</option>
          {ENTITY_FILTER.map((e) => <option key={e} value={e}>{entityLabel(e, t)}</option>)}
        </select>
        <button className={buttonClass('primary')}>{t('admin.audit.filter')}</button>
      </form>
      <ResponsiveList rows={rows} {...view(t)} emptyIcon="shield" empty={t('admin.audit.empty')}
        more={{ noun: t('admin.audit.noun'), load: more.bind(null, sp), total: c.n, cap: CAP }} />
    </>
  );
}
