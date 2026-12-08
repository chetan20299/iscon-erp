import type { Metadata } from 'next';
import Link from 'next/link';
import { Icon, type IconName } from '@/components/icon';
import { FilterBar, ResponsiveList, morePage, type ListRow, type ListView } from '@/components/list';
import { Badge, PageHeader, StatTile, cx, fmtDate, inr, inr2 } from '@/components/ui';
import { withTenant, type Tx } from '@/lib/db';
import { myLocations } from '@/lib/inventory';
import { LIST_SIZE, afterOf } from '@/lib/paging';
import { can, type Permission, PURCHASING } from '@/lib/permissions';
import { PO_STATUS, PR_STATUS, poLabel, prLabel } from '@/lib/purchasing';
import { billStateT } from '@/lib/franchise';
import { getT } from '@/lib/i18n/server';
import type { T } from '@/lib/i18n';
import { allowReadOnly, requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('nav:/purchases') };
}

const TABS = [['orders', 'purchasing.tab.orders'], ['requests', 'purchasing.tab.requests'], ['receipts', 'purchasing.tab.receipts'], ['bills', 'purchasing.tab.bills']] as const;
type Tab = (typeof TABS)[number][0];
const ACTIONS: { href: string; label: 'purchasing.act.request' | 'purchasing.act.newOrder' | 'purchasing.act.receive' | 'purchasing.act.enterBill'; icon: IconName; perm: Permission[]; tone: string }[] = [
  { href: '/purchases/requests/new', label: 'purchasing.act.request', icon: 'list', perm: ['purchase.request'], tone: 'bg-brand-600' },
  { href: '/purchases/orders/new', label: 'purchasing.act.newOrder', icon: 'cart', perm: ['purchase.request', 'purchase.approve'], tone: 'bg-saffron-600' },
  { href: '/purchases?tab=orders&status=open', label: 'purchasing.act.receive', icon: 'truck', perm: ['purchase.receive'], tone: 'bg-emerald-600' },
  { href: '/purchases/bills/new', label: 'purchasing.act.enterBill', icon: 'receipt', perm: ['payments.record', 'purchase.approve'], tone: 'bg-sky-600' },
];

type SP = Record<string, string | undefined>;

function filters(sp: SP) {
  const tab: Tab = (TABS.map((t) => t[0]) as string[]).includes(sp.tab ?? '') ? sp.tab as Tab : 'orders';
  return { tab, q: (sp.q ?? '').trim(), status: sp.status ?? '' };
}

/** One page of the current tab (LIMIT LIST_SIZE + 1), after the `after` cursor when given. */
async function listRows(tx: Tx, sp: SP) {
  const { tab, q, status } = filters(sp);
  const like = `%${q}%`;
  const after = afterOf(sp);
  return tab === 'requests' ? tx`
        SELECT count(*) OVER() AS total_count, r.id, r.number, r.status, r.needed_by, r.created_at, w.name AS warehouse, u.full_name AS by,
               (SELECT count(*)::int FROM purchase_request_lines l WHERE l.request_id = r.id) AS items
        FROM purchase_requests r JOIN warehouses w ON w.id = r.warehouse_id LEFT JOIN users u ON u.id = r.requested_by
        WHERE (${status}::text = '' OR r.status = ${status}) AND (${q}::text = '' OR r.number ILIKE ${like})
          AND (${after}::uuid IS NULL OR (r.created_at, r.id) < (SELECT x.created_at, x.id FROM purchase_requests x WHERE x.id = ${after}))
        ORDER BY r.created_at DESC, r.id DESC LIMIT ${LIST_SIZE + 1}`
    : tab === 'orders' ? tx`
        SELECT count(*) OVER() AS total_count, o.id, o.number, o.status, o.order_date, o.expected_date, o.total, v.name AS vendor, w.name AS warehouse
        FROM purchase_orders o JOIN vendors v ON v.id = o.vendor_id JOIN warehouses w ON w.id = o.warehouse_id
        WHERE (${status}::text = '' OR (${status} = 'open' AND o.status IN ('approved','sent','partly_received')) OR o.status = ${status})
          AND (${q}::text = '' OR o.number ILIKE ${like} OR v.name ILIKE ${like})
          AND (${after}::uuid IS NULL OR (o.created_at, o.id) < (SELECT x.created_at, x.id FROM purchase_orders x WHERE x.id = ${after}))
        ORDER BY o.created_at DESC, o.id DESC LIMIT ${LIST_SIZE + 1}`
    : tab === 'receipts' ? tx`
        SELECT count(*) OVER() AS total_count, g.id, g.number, g.received_on, g.challan_no, o.number AS po, v.name AS vendor, w.name AS warehouse,
               (SELECT coalesce(sum(rejected_qty), 0) > 0 FROM goods_receipt_lines l WHERE l.receipt_id = g.id) AS has_rejects
        FROM goods_receipts g JOIN purchase_orders o ON o.id = g.order_id JOIN vendors v ON v.id = g.vendor_id JOIN warehouses w ON w.id = g.warehouse_id
        WHERE (${q}::text = '' OR g.number ILIKE ${like} OR o.number ILIKE ${like} OR v.name ILIKE ${like})
          AND (${after}::uuid IS NULL OR (g.created_at, g.id) < (SELECT x.created_at, x.id FROM goods_receipts x WHERE x.id = ${after}))
        ORDER BY g.created_at DESC, g.id DESC LIMIT ${LIST_SIZE + 1}`
    : tx`
        SELECT count(*) OVER() AS total_count, i.id, i.number, i.vendor_invoice_no, i.invoice_date, i.due_date, i.total, i.status, b.outstanding, v.name AS vendor
        FROM purchase_invoices i JOIN purchase_invoice_balances b ON b.invoice_id = i.id JOIN vendors v ON v.id = i.vendor_id
        WHERE (${status}::text = '' OR (${status} = 'unpaid' AND i.status = 'open' AND b.outstanding > 0) OR (${status} = 'overdue' AND i.status = 'open' AND b.outstanding > 0 AND i.due_date < current_date) OR i.status = ${status})
          AND (${q}::text = '' OR i.number ILIKE ${like} OR i.vendor_invoice_no ILIKE ${like} OR v.name ILIKE ${like})
          AND (${after}::uuid IS NULL OR (i.invoice_date, i.created_at, i.id) < (SELECT x.invoice_date, x.created_at, x.id FROM purchase_invoices x WHERE x.id = ${after}))
        ORDER BY i.invoice_date DESC, i.created_at DESC, i.id DESC LIMIT ${LIST_SIZE + 1}`;
}

const billBadge = (t: T, r: ListRow) => { const [l, tone] = billStateT(t, r.status, Number(r.total), Number(r.outstanding), r.due_date); return <Badge tone={tone}>{l}</Badge>; };
const prBadge = (t: T, s: string) => <Badge tone={PR_STATUS[s][1]}>{prLabel(t, s)}</Badge>;
const poBadge = (t: T, s: string) => <Badge tone={PO_STATUS[s][1]}>{poLabel(t, s)}</Badge>;

const views = (t: T): Record<Tab, ListView<ListRow>> => ({
  requests: {
    href: (r) => `/purchases/requests/${r.id}`,
    mobileRow: (r) => ({ title: r.number, sub: `${r.warehouse} · ${r.items === 1 ? t('purchasing.itemsOne') : t('purchasing.itemsN', { n: r.items })} · ${fmtDate(r.created_at, t.locale)}`, badge: prBadge(t, r.status) }),
    columns: [
      { label: t('purchasing.c.request'), primary: true, cell: (r) => r.number },
      { label: t('purchasing.c.warehouse'), cell: (r) => r.warehouse },
      { label: t('purchasing.c.items'), align: 'right', cell: (r) => r.items },
      { label: t('purchasing.f.neededBy'), cell: (r) => r.needed_by ? fmtDate(r.needed_by, t.locale) : '—' },
      { label: t('purchasing.c.askedBy'), cell: (r) => r.by ?? '—' },
      { label: t('common.status'), badge: true, cell: (r) => prBadge(t, r.status) },
    ],
  },
  orders: {
    href: (r) => `/purchases/orders/${r.id}`,
    mobileRow: (r) => ({ title: `${r.number} · ${r.vendor}`, sub: `${r.warehouse} · ${fmtDate(r.order_date, t.locale)}`, value: inr(r.total), badge: poBadge(t, r.status) }),
    columns: [
      { label: t('purchasing.c.order'), primary: true, cell: (r) => r.number },
      { label: t('purchasing.f.vendor'), cell: (r) => r.vendor },
      { label: t('purchasing.f.deliverTo'), cell: (r) => r.warehouse },
      { label: t('common.date'), cell: (r) => fmtDate(r.order_date, t.locale) },
      { label: t('purchasing.c.expected'), cell: (r) => r.expected_date ? fmtDate(r.expected_date, t.locale) : '—' },
      { label: t('common.total'), align: 'right', cell: (r) => inr2(r.total) },
      { label: t('common.status'), badge: true, cell: (r) => poBadge(t, r.status) },
    ],
  },
  receipts: {
    href: (r) => `/purchases/receipts/${r.id}`,
    mobileRow: (r) => ({ title: `${r.number} · ${r.vendor}`, sub: `${r.po} · ${r.warehouse} · ${fmtDate(r.received_on, t.locale)}`, badge: r.has_rejects ? <Badge tone="amber">{t('purchasing.someRejected')}</Badge> : <Badge tone="green">{t('purchasing.allOk')}</Badge> }),
    columns: [
      { label: t('purchasing.c.receipt'), primary: true, cell: (r) => r.number },
      { label: t('purchasing.c.order'), cell: (r) => r.po },
      { label: t('purchasing.f.vendor'), cell: (r) => r.vendor },
      { label: t('purchasing.c.warehouse'), cell: (r) => r.warehouse },
      { label: t('purchasing.c.received'), cell: (r) => fmtDate(r.received_on, t.locale) },
      { label: t('purchasing.c.challan'), cell: (r) => r.challan_no ?? '—' },
      { label: t('purchasing.c.quality'), badge: true, cell: (r) => r.has_rejects ? <Badge tone="amber">{t('purchasing.someRejected')}</Badge> : <Badge tone="green">{t('purchasing.allOk')}</Badge> },
    ],
  },
  bills: {
    href: (r) => `/purchases/bills/${r.id}`,
    mobileRow: (r) => ({ title: `${r.vendor_invoice_no} · ${r.vendor}`, sub: `${r.number} · ${t('purchasing.dueOn', { date: fmtDate(r.due_date, t.locale) })}`, value: inr(r.outstanding > 0 ? r.outstanding : r.total), badge: billBadge(t, r) }),
    columns: [
      { label: t('purchasing.c.billNo'), primary: true, cell: (r) => r.vendor_invoice_no },
      { label: t('purchasing.c.ref'), cell: (r) => r.number },
      { label: t('purchasing.f.vendor'), cell: (r) => r.vendor },
      { label: t('purchasing.f.billDate'), cell: (r) => fmtDate(r.invoice_date, t.locale) },
      { label: t('purchasing.c.due'), cell: (r) => fmtDate(r.due_date, t.locale) },
      { label: t('common.total'), align: 'right', cell: (r) => inr2(r.total) },
      { label: t('purchasing.c.pending'), align: 'right', cell: (r) => inr2(r.outstanding) },
      { label: t('common.status'), badge: true, cell: (r) => billBadge(t, r) },
    ],
  },
});
const LIST = { requests: 'list', orders: 'cart', receipts: 'truck', bills: 'receipt' } as const satisfies Record<Tab, IconName>;

/** Infinite scroll: the next page of the same tab, status and search. */
async function more(sp: SP, after: string) {
  'use server';
  allowReadOnly();
  const ctx = await requireTenant(PURCHASING, 'purchases');
  return morePage(await withTenant(ctx, (tx) => listRows(tx, { ...sp, after })), views(await getT())[filters(sp).tab]);
}

export default async function PurchasesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await requireTenant(PURCHASING, 'purchases');
  const sp = { ...await searchParams };
  const { tab, q, status } = filters(sp);
  const t = await getT();

  const data = await withTenant(ctx, async (tx) => {
    const wids = (await myLocations(tx, ctx)).filter((l) => l.type === 'warehouse').map((l) => l.id);
    const [s] = await tx`
      SELECT (SELECT count(*)::int FROM purchase_requests WHERE status = 'submitted') + (SELECT count(*)::int FROM purchase_orders WHERE status = 'pending_approval') AS approvals,
             (SELECT count(*)::int FROM purchase_orders WHERE status IN ('approved','sent','partly_received') AND warehouse_id = ANY(${wids}::uuid[])) AS to_receive,
             (SELECT coalesce(sum(b.outstanding), 0) FROM purchase_invoices i JOIN purchase_invoice_balances b ON b.invoice_id = i.id WHERE i.status <> 'cancelled') AS payable,
             (SELECT coalesce(sum(b.outstanding), 0) FROM purchase_invoices i JOIN purchase_invoice_balances b ON b.invoice_id = i.id WHERE i.status = 'open' AND i.due_date < current_date) AS overdue,
             (SELECT coalesce(sum(total), 0) FROM purchase_orders WHERE status NOT IN ('cancelled','rejected') AND order_date >= date_trunc('month', current_date)) AS month`;
    const rows = await listRows(tx, sp);
    return { s, rows };
  });

  const actions = ACTIONS.filter((a) => a.perm.some((p) => can(ctx.permissions, p)));
  const statusOptions: Record<Tab, { value: string; label: string }[]> = {
    requests: [{ value: '', label: t('purchasing.allRequests') }, ...Object.keys(PR_STATUS).map((value) => ({ value, label: prLabel(t, value) }))],
    orders: [{ value: '', label: t('purchasing.allOrders') }, { value: 'open', label: t('purchasing.openToReceive') }, ...Object.keys(PO_STATUS).map((value) => ({ value, label: poLabel(t, value) }))],
    receipts: [],
    bills: [{ value: '', label: t('purchasing.allBills') }, { value: 'unpaid', label: t('purchasing.unpaid') }, { value: 'overdue', label: t('purchasing.overdue') }, { value: 'disputed', label: t('purchasing.disputed') }, { value: 'cancelled', label: t('purchasing.pr.cancelled') }],
  };

  return (
    <>
      <PageHeader title={t('nav:/purchases')} icon="receipt" subtitle={t('purchasing.flow')} />
      {actions.length > 0 && (
        <div className="mb-5 grid grid-cols-2 gap-2 min-[480px]:grid-cols-4 sm:gap-3">
          {actions.map((a) => (
            <Link key={a.href} href={a.href} className="flex min-h-24 flex-col items-center justify-center gap-2 rounded-2xl border border-line bg-white p-2 text-center text-sm font-semibold text-brand-800 shadow-card transition hover:-translate-y-0.5 hover:shadow-lift active:scale-95">
              <span className={cx('flex h-11 w-11 items-center justify-center rounded-2xl text-white shadow-card', a.tone)}><Icon name={a.icon} className="h-6 w-6" /></span><span className="min-w-0 [overflow-wrap:anywhere]">{t(a.label)}</span>
            </Link>
          ))}
        </div>
      )}
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t('purchasing.pr.submitted')} value={data.s.approvals} icon="clock" tone={data.s.approvals ? 'saffron' : 'green'} href="/purchases?tab=orders&status=pending_approval" />
        <StatTile label={t('dash.ordersToReceive')} value={data.s.to_receive} icon="truck" href="/purchases?tab=orders&status=open" />
        <StatTile label={t('dash.weOwe')} value={inr(data.s.payable)} icon="wallet" href="/payments" hint={Number(data.s.overdue) > 0 ? t('purchasing.amountOverdue', { amount: inr(data.s.overdue) }) : t('dash.nothingOverdue')} tone={Number(data.s.overdue) > 0 ? 'red' : 'brand'} />
        <StatTile label={t('purchasing.orderedMonth')} value={inr(data.s.month)} icon="chart" hint={t('purchasing.beforeCancelled')} />
      </div>

      <nav aria-label={t('purchasing.docs')} className="scroll-x -mx-4 mb-4 px-4">
        <ul className="flex gap-2">
          {TABS.map(([k, key]) => (
            <li key={k}><Link href={`/purchases?tab=${k}`} aria-current={tab === k ? 'page' : undefined}
              className={cx('inline-flex min-h-11 items-center whitespace-nowrap rounded-full px-4 text-sm font-semibold transition active:scale-95',
                tab === k ? 'bg-brand-700 text-white shadow-card' : 'border border-line bg-white text-brand-800 hover:border-brand-300')}>{t(key)}</Link></li>
          ))}
        </ul>
      </nav>
      <FilterBar hidden={{ tab }} q={q} placeholder={tab === 'bills' ? t('purchasing.searchBill') : t('purchasing.searchNumber')}
        selects={statusOptions[tab].length ? [{ name: 'status', label: t('common.status'), value: status, options: statusOptions[tab] }] : []} />

      <ResponsiveList rows={data.rows} {...views(t)[tab]} emptyIcon={LIST[tab]} empty={t(`purchasing.empty.${tab}`)}
        more={{ noun: t(`purchasing.noun.${tab}`), load: more.bind(null, sp) }} />
    </>
  );
}
