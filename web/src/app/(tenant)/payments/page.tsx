import type { Metadata } from 'next';
import Link from 'next/link';
import type { IconName } from '@/components/icon';
import { FilterBar, ResponsiveList, morePage, type ListRow, type ListView } from '@/components/list';
import { Badge, LinkButton, PageHeader, StatTile, cx, fmtDate, inr, inr2 } from '@/components/ui';
import { withTenant, type Tx } from '@/lib/db';
import { LIST_SIZE, afterOf } from '@/lib/paging';
import { can } from '@/lib/permissions';
import { PAYMENT_STATUS, methodsT, payLabel } from '@/lib/purchasing';
import { billStateT } from '@/lib/franchise';
import { getT } from '@/lib/i18n/server';
import type { T } from '@/lib/i18n';
import { allowReadOnly, requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('nav:/payments') };
}
const TABS = [['due', 'purchasing.ptab.due'], ['vendors', 'purchasing.ptab.vendors'], ['payments', 'nav:/payments'], ['notes', 'purchasing.ptab.notes']] as const;
type Tab = (typeof TABS)[number][0];

type SP = Record<string, string | undefined>;

function filters(sp: SP) {
  const tab: Tab = (TABS.map((t) => t[0]) as string[]).includes(sp.tab ?? '') ? sp.tab as Tab : 'due';
  return { tab, q: (sp.q ?? '').trim() };
}

/** One page of the current tab (LIMIT LIST_SIZE + 1), after the `after` cursor when given. */
async function listRows(tx: Tx, sp: SP) {
  const { tab, q } = filters(sp);
  const like = `%${q}%`;
  const after = afterOf(sp);
  return tab === 'due' ? tx`
        SELECT count(*) OVER() AS total_count, i.id, i.number, i.vendor_invoice_no, i.due_date, i.total, i.status, b.outstanding, v.name AS vendor, v.id AS vendor_id
        FROM purchase_invoices i JOIN purchase_invoice_balances b ON b.invoice_id = i.id JOIN vendors v ON v.id = i.vendor_id
        WHERE i.status IN ('open','disputed') AND b.outstanding > 0 AND (${q}::text = '' OR v.name ILIKE ${like} OR i.vendor_invoice_no ILIKE ${like})
          AND (${after}::uuid IS NULL OR (i.due_date, i.created_at, i.id) > (SELECT x.due_date, x.created_at, x.id FROM purchase_invoices x WHERE x.id = ${after}))
        ORDER BY i.due_date, i.created_at, i.id LIMIT ${LIST_SIZE + 1}`
    // Sorted by computed figures: the cursor row is looked up in the same CTE (amounts negated for the DESC parts).
    : tab === 'vendors' ? tx`
        WITH t AS (
          SELECT v.id, v.name, v.payment_terms_days, coalesce(l.balance, 0) AS balance, coalesce(o.overdue, 0) AS overdue, coalesce(a.advance, 0) AS advance
          FROM vendors v
          LEFT JOIN (SELECT vendor_id, sum(amount) AS balance FROM vendor_ledger GROUP BY vendor_id) l ON l.vendor_id = v.id
          LEFT JOIN (SELECT i.vendor_id, sum(b.outstanding) AS overdue FROM purchase_invoices i JOIN purchase_invoice_balances b ON b.invoice_id = i.id
                     WHERE i.status = 'open' AND i.due_date < current_date GROUP BY i.vendor_id) o ON o.vendor_id = v.id
          LEFT JOIN (SELECT vendor_id, sum(unallocated) AS advance FROM vendor_payment_balances GROUP BY vendor_id) a ON a.vendor_id = v.id
          WHERE (l.balance IS NOT NULL OR v.status = 'active') AND (${q}::text = '' OR v.name ILIKE ${like}))
        SELECT count(*) OVER() AS total_count, t.* FROM t
        WHERE ${after}::uuid IS NULL OR (-t.overdue, -t.balance, t.name, t.id) > (SELECT -x.overdue, -x.balance, x.name, x.id FROM t x WHERE x.id = ${after})
        ORDER BY -t.overdue, -t.balance, t.name, t.id LIMIT ${LIST_SIZE + 1}`
    : tab === 'payments' ? tx`
        SELECT count(*) OVER() AS total_count, p.id, p.number, p.kind, p.amount, p.method, p.reference, p.paid_on, p.status, v.name AS vendor, b.unallocated
        FROM vendor_payments p JOIN vendors v ON v.id = p.vendor_id JOIN vendor_payment_balances b ON b.payment_id = p.id
        WHERE (${q}::text = '' OR v.name ILIKE ${like} OR p.number ILIKE ${like} OR p.reference ILIKE ${like})
          AND (${after}::uuid IS NULL OR (p.paid_on, p.created_at, p.id) < (SELECT x.paid_on, x.created_at, x.id FROM vendor_payments x WHERE x.id = ${after}))
        ORDER BY p.paid_on DESC, p.created_at DESC, p.id DESC LIMIT ${LIST_SIZE + 1}`
    : tx`
        SELECT count(*) OVER() AS total_count, n.id, n.number, n.kind, n.amount, n.note_date, n.reason, n.status, v.name AS vendor
        FROM vendor_notes n JOIN vendors v ON v.id = n.vendor_id
        WHERE (${q}::text = '' OR v.name ILIKE ${like} OR n.number ILIKE ${like})
          AND (${after}::uuid IS NULL OR (n.note_date, n.created_at, n.id) < (SELECT x.note_date, x.created_at, x.id FROM vendor_notes x WHERE x.id = ${after}))
        ORDER BY n.note_date DESC, n.created_at DESC, n.id DESC LIMIT ${LIST_SIZE + 1}`;
}

const billBadge = (t: T, r: ListRow) => { const [l, tone] = billStateT(t, r.status, Number(r.total), Number(r.outstanding), r.due_date); return <Badge tone={tone}>{l}</Badge>; };
const payBadge = (t: T, r: ListRow) => <Badge tone={PAYMENT_STATUS[r.status][1]}>{r.kind === 'refund' ? t('purchasing.refund') : payLabel(t, r.status)}</Badge>;
const noteBadge = (t: T, r: ListRow) => <Badge tone={r.kind === 'debit' ? 'blue' : 'green'}>{r.kind === 'debit' ? t('purchasing.f.debitNote') : t('purchasing.f.creditNote')}</Badge>;

const views = (t: T, m = methodsT(t)): Record<Tab, ListView<ListRow>> => ({
  due: {
    href: (r) => `/purchases/bills/${r.id}`,
    mobileRow: (r) => ({ title: r.vendor, sub: `${r.vendor_invoice_no} · ${t('purchasing.dueOn', { date: fmtDate(r.due_date, t.locale) })}`, value: inr(r.outstanding), badge: billBadge(t, r) }),
    columns: [
      { label: t('purchasing.f.vendor'), primary: true, cell: (r) => r.vendor },
      { label: t('purchasing.c.billNo'), cell: (r) => r.vendor_invoice_no },
      { label: t('purchasing.c.due'), cell: (r) => fmtDate(r.due_date, t.locale) },
      { label: t('purchasing.billTotal'), align: 'right', cell: (r) => inr2(r.total) },
      { label: t('purchasing.c.pending'), align: 'right', cell: (r) => <strong>{inr2(r.outstanding)}</strong> },
      { label: t('common.status'), badge: true, cell: (r) => billBadge(t, r) },
    ],
  },
  vendors: {
    href: (r) => `/vendors/${r.id}/ledger`,
    mobileRow: (r) => ({ title: r.name, sub: Number(r.advance) > 0 ? t('purchasing.advanceN', { amount: inr(r.advance) }) : t('purchasing.daysCredit', { n: r.payment_terms_days }), value: inr(r.balance),
      badge: Number(r.overdue) > 0 ? <Badge tone="red">{t('purchasing.amountOverdue', { amount: inr(r.overdue) })}</Badge> : Number(r.balance) < 0 ? <Badge tone="blue">{t('purchasing.advance')}</Badge> : null }),
    columns: [
      { label: t('purchasing.f.vendor'), primary: true, cell: (r) => r.name },
      { label: t('purchasing.creditDays'), align: 'right', cell: (r) => r.payment_terms_days },
      { label: t('purchasing.balanceOwe'), align: 'right', cell: (r) => <strong>{inr2(r.balance)}</strong> },
      { label: t('purchasing.overdue'), align: 'right', cell: (r) => Number(r.overdue) ? <span className="font-semibold text-red-700">{inr2(r.overdue)}</span> : '—' },
      { label: t('purchasing.advance'), align: 'right', cell: (r) => Number(r.advance) ? inr2(r.advance) : '—' },
      { label: t('common.status'), badge: true, cell: (r) => Number(r.overdue) > 0 ? <Badge tone="red">{t('purchasing.overdue')}</Badge> : Number(r.balance) > 0 ? <Badge tone="amber">{t('purchasing.c.pending')}</Badge> : <Badge tone="green">{t('purchasing.clear')}</Badge> },
    ],
  },
  payments: {
    href: (r) => `/payments/${r.id}`,
    mobileRow: (r) => ({ title: `${r.vendor}`, sub: `${r.number} · ${m[r.method] ?? r.method}${r.reference ? ` ${r.reference}` : ''} · ${fmtDate(r.paid_on, t.locale)}`, value: inr(r.amount),
      badge: payBadge(t, r) }),
    columns: [
      { label: t('purchasing.payment'), primary: true, cell: (r) => r.number },
      { label: t('purchasing.f.vendor'), cell: (r) => r.vendor },
      { label: t('common.date'), cell: (r) => fmtDate(r.paid_on, t.locale) },
      { label: t('purchasing.method'), cell: (r) => `${m[r.method] ?? r.method}${r.reference ? ` · ${r.reference}` : ''}` },
      { label: t('common.amount'), align: 'right', cell: (r) => inr2(r.amount) },
      { label: t('purchasing.unused'), align: 'right', cell: (r) => Number(r.unallocated) > 0 ? <span className="text-saffron-700">{inr2(r.unallocated)}</span> : '—' },
      { label: t('common.status'), badge: true, cell: (r) => payBadge(t, r) },
    ],
  },
  notes: {
    href: (r) => `/payments/notes/${r.id}`,
    mobileRow: (r) => ({ title: r.vendor, sub: `${r.number} · ${r.reason}`, value: inr(r.amount), badge: noteBadge(t, r) }),
    columns: [
      { label: t('purchasing.f.note'), primary: true, cell: (r) => r.number },
      { label: t('purchasing.f.vendor'), cell: (r) => r.vendor },
      { label: t('common.date'), cell: (r) => fmtDate(r.note_date, t.locale) },
      { label: t('common.reason'), cell: (r) => r.reason },
      { label: t('common.amount'), align: 'right', cell: (r) => inr2(r.amount) },
      { label: t('purchasing.type'), badge: true, cell: (r) => noteBadge(t, r) },
    ],
  },
});
const LIST = { due: 'check', vendors: 'truck', payments: 'wallet', notes: 'receipt' } as const satisfies Record<Tab, IconName>;

/** Infinite scroll: the next page of the same tab and search. */
async function more(sp: SP, after: string) {
  'use server';
  allowReadOnly();
  const ctx = await requireTenant('payments.view', 'payments');
  return morePage(await withTenant(ctx, (tx) => listRows(tx, { ...sp, after })), views(await getT())[filters(sp).tab]);
}

export default async function PaymentsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await requireTenant('payments.view', 'payments');
  const sp = { ...await searchParams };
  const { tab, q } = filters(sp);
  const t = await getT();
  const d = await withTenant(ctx, async (tx) => {
    const [s] = await tx`
      SELECT (SELECT coalesce(sum(amount), 0) FROM vendor_ledger) AS balance,
             (SELECT coalesce(sum(b.outstanding), 0) FROM purchase_invoices i JOIN purchase_invoice_balances b ON b.invoice_id = i.id WHERE i.status = 'open' AND i.due_date < current_date) AS overdue,
             (SELECT coalesce(sum(b.outstanding), 0) FROM purchase_invoices i JOIN purchase_invoice_balances b ON b.invoice_id = i.id WHERE i.status = 'open' AND i.due_date BETWEEN current_date AND current_date + 7) AS week,
             (SELECT coalesce(sum(unallocated), 0) FROM vendor_payment_balances) AS advance,
             (SELECT count(*)::int FROM vendor_payments WHERE status = 'pending_approval') AS pending,
             (SELECT coalesce(sum(amount), 0) FROM vendor_payments WHERE status = 'posted' AND kind = 'payment' AND paid_on >= date_trunc('month', current_date)) AS paid_month`;
    const rows = await listRows(tx, sp);
    return { s, rows };
  });
  const canPay = can(ctx.permissions, 'payments.record');
  return (
    <>
      <PageHeader title={t('nav:/payments')} icon="wallet" subtitle={t('purchasing.paySub')}
        action={canPay && <LinkButton href="/payments/new" variant="accent" icon="plus">{t('purchasing.recordPayment')}</LinkButton>} />
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t('dash.weOwe')} value={inr(d.s.balance)} icon="wallet" hint={t('purchasing.paidMonth', { amount: inr(d.s.paid_month) })} href="/payments?tab=vendors" />
        <StatTile label={t('purchasing.overdue')} value={inr(d.s.overdue)} icon="alert" tone={Number(d.s.overdue) > 0 ? 'red' : 'green'} href="/payments?tab=due" />
        <StatTile label={t('purchasing.due7')} value={inr(d.s.week)} icon="calendar" tone={Number(d.s.week) > 0 ? 'saffron' : 'green'} href="/payments?tab=due" />
        <StatTile label={t('purchasing.advanceVendors')} value={inr(d.s.advance)} icon="clock" hint={d.s.pending ? (d.s.pending === 1 ? t('purchasing.payWaitOne') : t('purchasing.payWaitN', { n: d.s.pending })) : t('purchasing.notUsedBills')} tone={d.s.pending ? 'saffron' : 'brand'} href="/payments?tab=payments" />
      </div>
      <nav aria-label={t('purchasing.payViews')} className="scroll-x -mx-4 mb-4 px-4">
        <ul className="flex gap-2">
          {TABS.map(([k, key]) => (
            <li key={k}><Link href={`/payments?tab=${k}`} aria-current={tab === k ? 'page' : undefined}
              className={cx('inline-flex min-h-11 items-center whitespace-nowrap rounded-full px-4 text-sm font-semibold transition active:scale-95',
                tab === k ? 'bg-brand-700 text-white shadow-card' : 'border border-line bg-white text-brand-800 hover:border-brand-300')}>{t(key)}</Link></li>
          ))}
        </ul>
      </nav>
      <FilterBar hidden={{ tab }} q={q} placeholder={t('purchasing.searchPay')} />
      <ResponsiveList rows={d.rows} {...views(t)[tab]} emptyIcon={LIST[tab]} empty={t(`purchasing.pempty.${tab}`)}
        emptyAction={tab === 'notes' && canPay ? <LinkButton href="/payments/notes/new" variant="secondary">{t('purchasing.newNote')}</LinkButton> : undefined}
        more={{ noun: t(`purchasing.pnoun.${tab}`), load: more.bind(null, sp) }} />
    </>
  );
}
