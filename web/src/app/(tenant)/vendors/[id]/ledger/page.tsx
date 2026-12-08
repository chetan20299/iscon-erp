import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ResponsiveList } from '@/components/list';
import { BackLink, Badge, Card, LinkButton, PageHeader, cx, fmtDate, inr2 } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { can } from '@/lib/permissions';
import { getT } from '@/lib/i18n/server';
import { LEDGER_LABELS } from '@/lib/purchasing';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('master.ledger.title') };
}

const HREF: Record<string, (id: string) => string> = {
  bill: (id) => `/purchases/bills/${id}`, payment: (id) => `/payments/${id}`, refund: (id) => `/payments/${id}`, bounced: (id) => `/payments/${id}`,
  reversed: (id) => `/payments/${id}`, debit_note: (id) => `/payments/notes/${id}`, credit_note: (id) => `/payments/notes/${id}`,
};

export default async function VendorLedgerPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ from?: string; to?: string }> }) {
  const ctx = await requireTenant('payments.view', 'payments');
  const t = await getT();
  const entryLabel = (type: string) => t.dyn(`master.ledger.${type}`, LEDGER_LABELS[type] ?? type);
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const sp = await searchParams;
  const from = /^\d{4}-\d{2}-\d{2}$/.test(sp.from ?? '') ? sp.from! : null;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(sp.to ?? '') ? sp.to! : null;
  const d = await withTenant(ctx, async (tx) => {
    const [v] = await tx`SELECT id, name, payment_terms_days, opening_balance FROM vendors WHERE id = ${id}`;
    if (!v) return null;
    const [s] = await tx`SELECT
        (SELECT coalesce(sum(amount), 0) FROM vendor_ledger WHERE vendor_id = ${id}) AS closing,
        (SELECT coalesce(sum(amount), 0) FROM vendor_ledger WHERE vendor_id = ${id} AND ${from}::date IS NOT NULL AND entry_date < ${from}::date) AS opening_period,
        (SELECT coalesce(sum(total), 0) FROM purchase_invoices WHERE vendor_id = ${id} AND status <> 'cancelled') AS purchases,
        (SELECT coalesce(sum(amount), 0) FROM vendor_payments WHERE vendor_id = ${id} AND status = 'posted' AND kind = 'payment') AS paid,
        (SELECT coalesce(sum(amount), 0) FROM vendor_notes WHERE vendor_id = ${id} AND status = 'posted') AS notes,
        (SELECT coalesce(sum(unallocated), 0) FROM vendor_payment_balances WHERE vendor_id = ${id}) AS advance,
        (SELECT coalesce(sum(b.outstanding), 0) FROM purchase_invoices i JOIN purchase_invoice_balances b ON b.invoice_id = i.id WHERE i.vendor_id = ${id} AND i.status = 'open' AND i.due_date < current_date) AS overdue`;
    // Running balance over the whole history, then filtered to the period, so the balance column is always right.
    const rows = await tx`SELECT * FROM (
        SELECT entry_date, entry_at, entry_type, doc_id, doc_no, amount,
               sum(amount) OVER (ORDER BY entry_date, entry_at, doc_no ROWS UNBOUNDED PRECEDING) AS balance
        FROM vendor_ledger WHERE vendor_id = ${id}) x
      WHERE (${from}::date IS NULL OR entry_date >= ${from}::date) AND (${to}::date IS NULL OR entry_date <= ${to}::date)
      ORDER BY entry_date DESC, entry_at DESC LIMIT 500`;
    type Row = { entry_date: Date; entry_type: string; doc_id: string | null; doc_no: string; amount: string; balance: string };
    return { v, s, rows: (rows as unknown as Row[]).map((r, i) => ({ ...r, id: `${r.doc_id ?? 'open'}-${r.entry_type}-${i}` })) };
  });
  if (!d) notFound();
  const { v, s } = d;
  const tile = (label: string, value: string, cls = 'text-brand-800') => <Card><p className="text-sm text-muted">{label}</p><p className={cx('font-display text-lg font-extrabold [overflow-wrap:anywhere] sm:text-xl', cls)}>{value}</p></Card>;
  return (
    <div className="w-full space-y-4">
      <PageHeader back={<BackLink href={`/vendors/${v.id}`}>{v.name}</BackLink>} title={t('master.ledger.title')} icon="ledger" subtitle={t('master.ledger.subtitle', { name: v.name, days: v.payment_terms_days })}
        action={can(ctx.permissions, 'payments.record') ? <LinkButton href={`/payments/new?vendor=${v.id}`} variant="accent" icon="wallet">{t('master.ledger.record')}</LinkButton> : undefined} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tile(t('master.ledger.closing'), inr2(s.closing), Number(s.closing) > 0 ? 'text-red-700' : 'text-emerald-700')}
        {tile(t('master.vd.overdue'), inr2(s.overdue), Number(s.overdue) > 0 ? 'text-red-700' : 'text-brand-800')}
        {tile(t('master.ledger.purchases'), inr2(s.purchases))}
        {tile(t('master.ledger.paid'), inr2(s.paid), 'text-emerald-700')}
        {tile(t('master.ledger.opening'), inr2(v.opening_balance))}
        {tile(t('master.ledger.notes'), inr2(s.notes))}
        {tile(t('master.ledger.advance'), inr2(s.advance), 'text-saffron-700')}
        {tile(t('master.ledger.pending'), inr2(Math.max(0, Number(s.closing))))}
      </div>
      <form className="flex flex-wrap items-end gap-2">
        <label className="text-sm font-semibold">{t('master.ledger.from')}<input type="date" name="from" defaultValue={from ?? ''} className="mt-1 block min-h-12 rounded-full border border-stone-300 bg-white px-4" /></label>
        <label className="text-sm font-semibold">{t('master.ledger.to')}<input type="date" name="to" defaultValue={to ?? ''} className="mt-1 block min-h-12 rounded-full border border-stone-300 bg-white px-4" /></label>
        <button className="min-h-12 rounded-full bg-brand-700 px-6 font-semibold text-white">{t('master.ledger.show')}</button>
      </form>
      {from && <p className="text-sm text-muted">{t('master.ledger.before', { date: fmtDate(from, t.locale) })} <strong>{inr2(s.opening_period)}</strong></p>}
      <ResponsiveList rows={d.rows} href={(r) => (r.doc_id && HREF[r.entry_type] ? HREF[r.entry_type](r.doc_id) : `/vendors/${v.id}`)} emptyIcon="ledger" empty={t('master.ledger.empty')}
        mobileRow={(r) => ({ title: entryLabel(r.entry_type), sub: `${r.doc_no} · ${fmtDate(r.entry_date, t.locale)} · ${t('master.bal', { value: inr2(r.balance) })}`,
          value: <span className={Number(r.amount) > 0 ? 'text-red-700' : 'text-emerald-700'}>{Number(r.amount) > 0 ? '+' : '−'}{inr2(Math.abs(Number(r.amount)))}</span> })}
        columns={[
          { label: t('common.date'), primary: true, cell: (r) => fmtDate(r.entry_date, t.locale) },
          { label: t('master.col.entry'), cell: (r) => <Badge tone={Number(r.amount) > 0 ? 'amber' : 'green'}>{entryLabel(r.entry_type)}</Badge> },
          { label: t('master.col.document'), cell: (r) => r.doc_no },
          { label: t('master.col.oweMore'), align: 'right', cell: (r) => Number(r.amount) > 0 ? inr2(r.amount) : '' },
          { label: t('master.col.paidLess'), align: 'right', cell: (r) => Number(r.amount) < 0 ? inr2(-Number(r.amount)) : '' },
          { label: t('master.col.balance'), align: 'right', cell: (r) => <strong>{inr2(r.balance)}</strong> },
        ]} />
      <p className="text-sm text-muted">{t('master.ledger.note')}</p>
    </div>
  );
}
