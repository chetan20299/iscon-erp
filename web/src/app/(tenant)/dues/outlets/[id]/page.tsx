import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ResponsiveList } from '@/components/list';
import { BackLink, Badge, Card, LinkButton, PageHeader, cx, fmtDate, inr2 } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { ledgerLabel, outletDues } from '@/lib/franchise';
import type { Key } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';
import { can } from '@/lib/permissions';
import { outletScope } from '@/lib/scope';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('dues.ledger.title') };
}

export default async function OutletLedgerPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ from?: string; to?: string }> }) {
  const ctx = await requireTenant('payments.view', 'franchise_ordering');
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const sp = await searchParams;
  const t = await getT();
  const L = t.locale;
  const from = /^\d{4}-\d{2}-\d{2}$/.test(sp.from ?? '') ? sp.from! : null;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(sp.to ?? '') ? sp.to! : null;
  const d = await withTenant(ctx, async (tx) => {
    const [o] = await tx`SELECT o.id, o.name FROM outlets o WHERE o.id = ${id} AND ${outletScope(tx, ctx)}`;
    if (!o) return null;
    const [s] = await tx`SELECT
        (SELECT coalesce(sum(amount), 0) FROM outlet_ledger WHERE outlet_id = ${id}) AS closing,
        (SELECT coalesce(sum(amount), 0) FROM outlet_ledger WHERE outlet_id = ${id} AND ${from}::date IS NOT NULL AND entry_date < ${from}::date) AS opening_period,
        (SELECT coalesce(sum(total), 0) FROM franchise_invoices WHERE outlet_id = ${id} AND status <> 'cancelled') AS billed,
        (SELECT coalesce(sum(amount), 0) FROM franchise_payments WHERE outlet_id = ${id} AND status = 'posted') AS paid,
        (SELECT coalesce(sum(b.unallocated), 0) FROM franchise_payments p JOIN franchise_payment_balances b ON b.payment_id = p.id WHERE p.outlet_id = ${id}) AS advance`;
    const rows = await tx`SELECT * FROM (
        SELECT entry_date, entry_at, entry_type, doc_id, doc_no, amount,
               sum(amount) OVER (ORDER BY entry_date, entry_at, doc_no ROWS UNBOUNDED PRECEDING) AS balance
        FROM outlet_ledger WHERE outlet_id = ${id}) x
      WHERE (${from}::date IS NULL OR entry_date >= ${from}::date) AND (${to}::date IS NULL OR entry_date <= ${to}::date)
      ORDER BY entry_date DESC, entry_at DESC LIMIT 500`;
    type Row = { entry_date: Date; entry_type: string; doc_id: string; doc_no: string; amount: string; balance: string };
    return { o, s, dues: await outletDues(tx, id), rows: (rows as unknown as Row[]).map((r, i) => ({ ...r, id: `${r.doc_id}-${r.entry_type}-${i}` })) };
  });
  if (!d) notFound();
  const { o, s } = d;
  const tile = (label: Key, value: string, cls = 'text-brand-800') => <Card><p className="text-sm text-muted">{t(label)}</p><p className={cx('font-display text-lg font-extrabold sm:text-xl', cls)}>{value}</p></Card>;
  const href = (r: (typeof d.rows)[number]) => (r.entry_type === 'invoice' ? `/dues/invoices/${r.doc_id}` : `/dues/payments/${r.doc_id}`);
  return (
    <div className="w-full space-y-4">
      <PageHeader back={<BackLink href="/dues?tab=outlets">{t('dues.title')}</BackLink>} title={t('dues.ledger.title')} icon="ledger" subtitle={`${o.name} · ${t('dues.creditDays', { days: d.dues.terms })}${d.dues.creditLimit != null ? ` · ${t('dues.limitAmt', { amount: inr2(d.dues.creditLimit) })}` : ''}`}
        action={can(ctx.permissions, 'payments.record') ? <LinkButton href={`/dues/payments/new?outlet=${o.id}`} variant="accent" icon="wallet">{t('dues.recordPayment')}</LinkButton> : undefined} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        {tile('dues.col.balance', inr2(s.closing), Number(s.closing) > 0 ? 'text-red-700' : 'text-emerald-700')}
        {tile('dues.overdue', inr2(d.dues.overdue), d.dues.overdue > 0 ? 'text-red-700' : 'text-brand-800')}
        {tile('dues.advance', inr2(s.advance), 'text-saffron-700')}
        {tile('dues.ledger.totalInvoiced', inr2(s.billed))}
        {tile('dues.ledger.totalReceived', inr2(s.paid), 'text-emerald-700')}
      </div>
      <form className="flex flex-wrap items-end gap-2">
        <label className="text-sm font-semibold">{t('dues.ledger.from')}<input type="date" name="from" defaultValue={from ?? ''} className="mt-1 block min-h-12 rounded-full border border-stone-300 bg-white px-4" /></label>
        <label className="text-sm font-semibold">{t('dues.ledger.to')}<input type="date" name="to" defaultValue={to ?? ''} className="mt-1 block min-h-12 rounded-full border border-stone-300 bg-white px-4" /></label>
        <button className="min-h-12 rounded-full bg-brand-700 px-6 font-semibold text-white">{t('dues.ledger.show')}</button>
      </form>
      {from && <p className="text-sm text-muted">{t('dues.ledger.balanceBefore', { date: fmtDate(from, L) })} <strong>{inr2(s.opening_period)}</strong></p>}
      <ResponsiveList rows={d.rows} href={href} emptyIcon="ledger" empty={t('dues.ledger.empty')}
        mobileRow={(r) => ({ title: ledgerLabel(t, r.entry_type), sub: `${r.doc_no} · ${fmtDate(r.entry_date, L)} · ${t('dues.ledger.bal', { amount: inr2(r.balance) })}`,
          value: <span className={Number(r.amount) > 0 ? 'text-red-700' : 'text-emerald-700'}>{Number(r.amount) > 0 ? '+' : '−'}{inr2(Math.abs(Number(r.amount)))}</span> })}
        columns={[
          { label: t('dues.ledger.date'), primary: true, cell: (r) => fmtDate(r.entry_date, L) },
          { label: t('dues.ledger.entry'), cell: (r) => <Badge tone={Number(r.amount) > 0 ? 'amber' : 'green'}>{ledgerLabel(t, r.entry_type)}</Badge> },
          { label: t('dues.ledger.document'), cell: (r) => r.doc_no },
          { label: t('dues.ledger.dr'), align: 'right', cell: (r) => Number(r.amount) > 0 ? inr2(r.amount) : '' },
          { label: t('dues.ledger.cr'), align: 'right', cell: (r) => Number(r.amount) < 0 ? inr2(-Number(r.amount)) : '' },
          { label: t('dues.ledger.balance'), align: 'right', cell: (r) => <strong>{inr2(r.balance)}</strong> },
        ]} />
      <p className="text-sm text-muted">{t('dues.ledger.note')}</p>
    </div>
  );
}
