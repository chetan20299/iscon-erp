import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { IconName } from '@/components/icon';
import { FilterBar, ResponsiveList, morePage, type ListRow, type ListView } from '@/components/list';
import { Badge, LinkButton, PageHeader, StatTile, cx, fmtDate, inr, inr2 } from '@/components/ui';
import { withTenant, type Tx } from '@/lib/db';
import { billStateT, methodLabel, paymentStatus } from '@/lib/franchise';
import type { Key, T } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';
import { LIST_SIZE, afterOf } from '@/lib/paging';
import { can } from '@/lib/permissions';
import { PAYMENT_METHODS } from '@/lib/purchasing';
import { outletScope } from '@/lib/scope';
import { allowReadOnly, requireTenant, type TenantContext } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('dues.title') };
}

type SP = Record<string, string | undefined>;
type Tab = 'outlets' | 'invoices' | 'payments';

async function guard() {
  const ctx = await requireTenant(undefined, 'franchise_ordering');
  const office = can(ctx.permissions, 'payments.view');
  if (!office && !can(ctx.permissions, 'orders.place')) redirect('/no-access');
  return { ctx, office };
}

function filters(sp: SP, office: boolean) {
  const TABS = [...(office ? [['outlets', 'dues.tab.outlets']] : []), ['invoices', 'dues.tab.invoices'], ['payments', 'dues.tab.payments']] as [Tab, Key][];
  const tab = TABS.find((t) => t[0] === sp.tab)?.[0] ?? TABS[0][0];
  const q = (sp.q ?? '').trim();
  const outlet = sp.outlet && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sp.outlet) ? sp.outlet : '';
  return { TABS, tab, q, outlet };
}

/** One page of the current tab (LIMIT LIST_SIZE + 1), after the `after` cursor when given. Mixed sort directions are
 *  turned into one direction (negated numbers / dates) so a single row comparison continues after the cursor row. */
async function listRows(tx: Tx, ctx: TenantContext, office: boolean, sp: SP) {
  const { tab, q, outlet } = filters(sp, office);
  const like = `%${q}%`;
  const after = afterOf(sp);
  const scope = outletScope(tx, ctx);
  const one = tx`(${outlet}::text = '' OR o.id = ${outlet || null}::uuid)`;
  return tab === 'outlets' ? tx`
        WITH t AS (
          SELECT o.id, o.name, o.code, o.credit_limit, o.payment_terms_days, coalesce(l.balance, 0) AS balance, coalesce(od.overdue, 0) AS overdue
          FROM outlets o
          LEFT JOIN (SELECT outlet_id, sum(amount) AS balance FROM outlet_ledger GROUP BY outlet_id) l ON l.outlet_id = o.id
          LEFT JOIN (SELECT i.outlet_id, sum(b.outstanding) AS overdue FROM franchise_invoices i JOIN franchise_invoice_balances b ON b.invoice_id = i.id
                     WHERE i.status = 'open' AND i.due_date < current_date GROUP BY i.outlet_id) od ON od.outlet_id = o.id
          WHERE ${scope} AND (l.balance IS NOT NULL OR o.status = 'active') AND (${q}::text = '' OR o.name ILIKE ${like} OR o.code ILIKE ${like}))
        SELECT count(*) OVER() AS total_count, t.* FROM t
        WHERE ${after}::uuid IS NULL OR (-t.overdue, -t.balance, t.name, t.id) > (SELECT -x.overdue, -x.balance, x.name, x.id FROM t x WHERE x.id = ${after})
        ORDER BY -t.overdue, -t.balance, t.name, t.id LIMIT ${LIST_SIZE + 1}`
    : tab === 'invoices' ? tx`
        SELECT count(*) OVER() AS total_count, i.id, i.number, i.invoice_date, i.due_date, i.total, i.status, b.outstanding, o.name AS outlet
        FROM franchise_invoices i JOIN franchise_invoice_balances b ON b.invoice_id = i.id JOIN outlets o ON o.id = i.outlet_id
        WHERE ${scope} AND ${one} AND (${q}::text = '' OR i.number ILIKE ${like} OR o.name ILIKE ${like})
          AND (${after}::uuid IS NULL OR ((i.status = 'open' AND b.outstanding > 0), -(i.due_date - DATE '2000-01-01'), i.created_at, i.id)
            < (SELECT (x.status = 'open' AND xb.outstanding > 0), -(x.due_date - DATE '2000-01-01'), x.created_at, x.id
               FROM franchise_invoices x JOIN franchise_invoice_balances xb ON xb.invoice_id = x.id WHERE x.id = ${after}))
        ORDER BY (i.status = 'open' AND b.outstanding > 0) DESC, i.due_date, i.created_at DESC, i.id DESC LIMIT ${LIST_SIZE + 1}`
    : tx`
        SELECT count(*) OVER() AS total_count, f.id, f.number, f.amount, f.method, f.reference, f.paid_on, f.status, o.name AS outlet
        FROM franchise_payments f JOIN outlets o ON o.id = f.outlet_id
        WHERE ${scope} AND ${one} AND (${q}::text = '' OR f.number ILIKE ${like} OR f.reference ILIKE ${like} OR o.name ILIKE ${like})
          AND (${after}::uuid IS NULL OR (f.status = 'pending', f.paid_on, f.created_at, f.id)
            < (SELECT x.status = 'pending', x.paid_on, x.created_at, x.id FROM franchise_payments x WHERE x.id = ${after}))
        ORDER BY (f.status = 'pending') DESC, f.paid_on DESC, f.created_at DESC, f.id DESC LIMIT ${LIST_SIZE + 1}`;
}

const views = (t: T): Record<Tab, ListView<ListRow>> => {
const L = t.locale;
const invBadge = (r: ListRow) => { const [l, tone] = billStateT(t, r.status, Number(r.total), Number(r.outstanding), r.due_date); return <Badge tone={tone}>{l}</Badge>; };
const payBadge = (r: ListRow) => { const [l, tone] = paymentStatus(t, r.status); return <Badge tone={tone}>{l}</Badge>; };
const method = (r: ListRow) => methodLabel(t, r.method, PAYMENT_METHODS[r.method]);
return {
  outlets: {
    href: (r) => `/dues/outlets/${r.id}`,
    mobileRow: (r) => ({ title: r.name, sub: `${t('dues.creditDays', { days: r.payment_terms_days })}${r.credit_limit != null ? ` · ${t('dues.limitAmt', { amount: inr(r.credit_limit) })}` : ''}`, value: inr(r.balance),
      badge: Number(r.overdue) > 0 ? <Badge tone="red">{t('dues.overdueBadge', { amount: inr(r.overdue) })}</Badge> : Number(r.balance) < 0 ? <Badge tone="blue">{t('dues.advanceBadge')}</Badge> : null }),
    columns: [
      { label: t('dues.col.outlet'), primary: true, cell: (r) => r.name },
      { label: t('dues.col.creditDays'), align: 'right', cell: (r) => r.payment_terms_days },
      { label: t('dues.col.creditLimit'), align: 'right', cell: (r) => r.credit_limit != null ? inr2(r.credit_limit) : t('dues.noLimit') },
      { label: t('dues.col.balance'), align: 'right', cell: (r) => <strong>{inr2(r.balance)}</strong> },
      { label: t('dues.col.overdue'), align: 'right', cell: (r) => Number(r.overdue) ? <span className="font-semibold text-red-700">{inr2(r.overdue)}</span> : '—' },
      { label: t('dues.col.status'), badge: true, cell: (r) => Number(r.overdue) > 0 ? <Badge tone="red">{t('dues.st.overdue')}</Badge> : Number(r.balance) > 0 ? <Badge tone="amber">{t('dues.st.pending')}</Badge> : <Badge tone="green">{t('dues.st.clear')}</Badge> },
    ],
  },
  invoices: {
    href: (r) => `/dues/invoices/${r.id}`,
    mobileRow: (r) => ({ title: `${r.number} · ${r.outlet}`, sub: t('dues.invSub', { date: fmtDate(r.due_date, L), amount: inr(r.total) }), value: inr(r.outstanding), badge: invBadge(r) }),
    columns: [
      { label: t('dues.col.invoice'), primary: true, cell: (r) => r.number },
      { label: t('dues.col.outlet'), cell: (r) => r.outlet },
      { label: t('dues.col.date'), cell: (r) => fmtDate(r.invoice_date, L) },
      { label: t('dues.col.due'), cell: (r) => fmtDate(r.due_date, L) },
      { label: t('dues.col.total'), align: 'right', cell: (r) => inr2(r.total) },
      { label: t('dues.col.pending'), align: 'right', cell: (r) => <strong>{inr2(r.outstanding)}</strong> },
      { label: t('dues.col.status'), badge: true, cell: invBadge },
    ],
  },
  payments: {
    href: (r) => `/dues/payments/${r.id}`,
    mobileRow: (r) => ({ title: r.outlet, sub: `${r.number} · ${method(r)}${r.reference ? ` ${r.reference}` : ''} · ${fmtDate(r.paid_on, L)}`, value: inr(r.amount),
      badge: payBadge(r) }),
    columns: [
      { label: t('dues.col.payment'), primary: true, cell: (r) => r.number },
      { label: t('dues.col.outlet'), cell: (r) => r.outlet },
      { label: t('dues.col.date'), cell: (r) => fmtDate(r.paid_on, L) },
      { label: t('dues.col.method'), cell: (r) => `${method(r)}${r.reference ? ` · ${r.reference}` : ''}` },
      { label: t('dues.col.amount'), align: 'right', cell: (r) => inr2(r.amount) },
      { label: t('dues.col.status'), badge: true, cell: payBadge },
    ],
  },
};
};
const LIST: Record<Tab, { noun: Key; icon: IconName; empty: Key }> = {
  outlets: { noun: 'dues.noun.outlets', icon: 'store', empty: 'dues.empty.outlets' },
  invoices: { noun: 'dues.noun.invoices', icon: 'receipt', empty: 'dues.empty.invoices' },
  payments: { noun: 'dues.noun.payments', icon: 'wallet', empty: 'dues.empty.payments' },
};

/** Infinite scroll: the next page of the same tab, outlet, search and scope. */
async function more(sp: SP, after: string) {
  'use server';
  allowReadOnly();
  const { ctx, office } = await guard();
  return morePage(await withTenant(ctx, (tx) => listRows(tx, ctx, office, { ...sp, after })), views(await getT())[filters(sp, office).tab]);
}

export default async function DuesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const { ctx, office } = await guard();
  const t = await getT();
  const p = ctx.permissions;
  const sp = { ...await searchParams };
  const { TABS, tab, q, outlet } = filters(sp, office);
  const d = await withTenant(ctx, async (tx) => {
    const scope = outletScope(tx, ctx);
    const one = tx`(${outlet}::text = '' OR o.id = ${outlet || null}::uuid)`;
    const [s] = await tx`
      SELECT (SELECT coalesce(sum(b.outstanding), 0) FROM franchise_invoices i JOIN franchise_invoice_balances b ON b.invoice_id = i.id JOIN outlets o ON o.id = i.outlet_id
              WHERE i.status = 'open' AND ${scope} AND ${one}) AS outstanding,
             (SELECT coalesce(sum(b.outstanding), 0) FROM franchise_invoices i JOIN franchise_invoice_balances b ON b.invoice_id = i.id JOIN outlets o ON o.id = i.outlet_id
              WHERE i.status = 'open' AND i.due_date < current_date AND ${scope} AND ${one}) AS overdue,
             (SELECT count(*)::int FROM franchise_payments f JOIN outlets o ON o.id = f.outlet_id WHERE f.status = 'pending' AND ${scope} AND ${one}) AS pending,
             (SELECT coalesce(sum(f.amount), 0) FROM franchise_payments f JOIN outlets o ON o.id = f.outlet_id WHERE f.status = 'pending' AND ${scope} AND ${one}) AS pending_amt,
             (SELECT coalesce(sum(b.unallocated), 0) FROM franchise_payments f JOIN franchise_payment_balances b ON b.payment_id = f.id JOIN outlets o ON o.id = f.outlet_id
              WHERE ${scope} AND ${one}) AS advance,
             (SELECT coalesce(sum(f.amount), 0) FROM franchise_payments f JOIN outlets o ON o.id = f.outlet_id
              WHERE f.status = 'posted' AND f.paid_on >= date_trunc('month', current_date) AND ${scope} AND ${one}) AS paid_month`;
    const rows = await listRows(tx, ctx, office, sp);
    const [on] = outlet ? await tx`SELECT name FROM outlets o WHERE o.id = ${outlet} AND ${scope}` : [];
    return { s, rows, outletName: on?.name as string | undefined };
  });
  const keep = outlet ? `&outlet=${outlet}` : '';
  return (
    <>
      <PageHeader title={office ? t('dues.title') : t('dues.myTitle')} icon="ledger"
        subtitle={d.outletName ? t('dues.subOutlet', { outlet: d.outletName }) : t('dues.sub')}
        action={(can(p, 'payments.record') || can(p, 'orders.place')) && <LinkButton href={`/dues/payments/new${outlet ? `?outlet=${outlet}` : ''}`} variant="accent" icon="plus">{office ? t('dues.recordPayment') : t('dues.reportPayment')}</LinkButton>} />
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={office ? t('dues.outletsOwe') : t('dues.dueNow')} value={inr(d.s.outstanding)} icon="wallet" hint={t('dues.paidMonth', { amount: inr(d.s.paid_month) })} href={`/dues?tab=invoices${keep}`} />
        <StatTile label={t('dues.overdue')} value={inr(d.s.overdue)} icon="alert" tone={Number(d.s.overdue) > 0 ? 'red' : 'green'} href={`/dues?tab=invoices${keep}`} />
        <StatTile label={t('dues.beingChecked')} value={d.s.pending ? inr(d.s.pending_amt) : '—'} icon="clock" tone={d.s.pending ? 'saffron' : 'green'}
          hint={d.s.pending ? (d.s.pending === 1 ? t('dues.notConfirmedOne') : t('dues.notConfirmed', { count: d.s.pending })) : t('dues.noWaiting')} href={`/dues?tab=payments${keep}`} />
        <StatTile label={t('dues.advance')} value={inr(d.s.advance)} icon="check" hint={t('dues.advanceHint')} />
      </div>
      <nav aria-label={t('dues.views')} className="scroll-x -mx-4 mb-4 px-4">
        <ul className="flex gap-2">
          {TABS.map(([k, label]) => (
            <li key={k}><Link href={`/dues?tab=${k}${keep}`} aria-current={tab === k ? 'page' : undefined}
              className={cx('inline-flex min-h-11 items-center whitespace-nowrap rounded-full px-4 text-sm font-semibold transition active:scale-95',
                tab === k ? 'bg-brand-700 text-white shadow-card' : 'border border-line bg-white text-brand-800 hover:border-brand-300')}>{t(label)}</Link></li>
          ))}
          {outlet && <li><Link href={`/dues?tab=${tab}`} className="inline-flex min-h-11 items-center whitespace-nowrap rounded-full border border-line bg-white px-4 text-sm font-semibold text-muted">{t('dues.allOutlets')}</Link></li>}
        </ul>
      </nav>
      <FilterBar hidden={{ tab, ...(outlet ? { outlet } : {}) }} q={q} placeholder={tab === 'outlets' ? t('dues.searchOutlet') : t('dues.searchAll')} />
      <ResponsiveList rows={d.rows} {...views(t)[tab]} emptyIcon={LIST[tab].icon} empty={t(LIST[tab].empty)}
        more={{ noun: t(LIST[tab].noun), load: more.bind(null, sp) }} />
    </>
  );
}
