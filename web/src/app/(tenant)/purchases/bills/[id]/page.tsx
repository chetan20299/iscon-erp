import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { billStatusAction } from '@/app/actions/purchasing';
import { ResponsiveList } from '@/components/list';
import { DecisionForm } from '@/components/purchase-forms';
import { Settlements, toSettlement } from '@/components/settlements';
import { PostedToast } from '@/components/stock-forms';
import { DocumentButtons, PreviewButton } from '@/components/preview';
import { kindOf } from '@/lib/preview-kind';
import { Alert, Badge, BackLink, Card, LinkButton, PageHeader, SectionTitle, fmtDate, fmtDateTime, inr2 } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { printHref } from '@/lib/print-docs';
import { can } from '@/lib/permissions';
import { fiscalYear } from '@/lib/purchasing';
import { billStateT } from '@/lib/franchise';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';
import { fmtQty } from '@/lib/units';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('purchasing.vendorBill') };
}

export default async function BillPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  const ctx = await requireTenant('payments.view', 'purchases');
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const d = await withTenant(ctx, async (tx) => {
    const [b] = await tx`SELECT i.*, x.settled, x.outstanding, v.name AS vendor, o.number AS po, u.full_name AS by, bd.mime_type AS doc_mime FROM purchase_invoices i
      JOIN purchase_invoice_balances x ON x.invoice_id = i.id JOIN vendors v ON v.id = i.vendor_id LEFT JOIN purchase_orders o ON o.id = i.order_id
      LEFT JOIN users u ON u.id = i.created_by LEFT JOIN documents bd ON bd.id = i.document_id WHERE i.id = ${id}`;
    if (!b) return null;
    const lines = await tx`SELECT il.id, il.description, il.qty, il.rate, il.gst_rate, il.taxable, il.tax, un.code AS unit, il.product_id,
        ol.rate AS po_rate, coalesce((SELECT sum(g.accepted_qty) FROM goods_receipt_lines g WHERE g.order_line_id = il.order_line_id), 0) AS accepted,
        coalesce((SELECT sum(x.qty) FROM purchase_invoice_lines x JOIN purchase_invoices xi ON xi.id = x.invoice_id WHERE x.order_line_id = il.order_line_id AND xi.status <> 'cancelled'), 0) AS billed_all,
        il.order_line_id
      FROM purchase_invoice_lines il LEFT JOIN units un ON un.id = il.unit_id LEFT JOIN purchase_order_lines ol ON ol.id = il.order_line_id WHERE il.invoice_id = ${id} ORDER BY il.description`;
    const allocs = await tx`SELECT a.*, u.full_name AS by, coalesce(p.number, n.number) AS doc_no, coalesce(a.payment_id, a.note_id) AS doc_id,
        EXISTS (SELECT 1 FROM payment_allocations r WHERE r.reverses_id = a.id) AS reversed
      FROM payment_allocations a LEFT JOIN vendor_payments p ON p.id = a.payment_id LEFT JOIN vendor_notes n ON n.id = a.note_id LEFT JOIN users u ON u.id = a.created_by
      WHERE a.invoice_id = ${id} ORDER BY a.created_at`;
    const [{ advance }] = await tx`SELECT coalesce(sum(unallocated), 0) AS advance FROM vendor_payment_balances WHERE vendor_id = ${b.vendor_id}`;
    return { b, lines, allocs: allocs.map(toSettlement), advance: Number(advance) };
  });
  if (!d) notFound();
  const { b } = d;
  const t = await getT();
  const [label, tone] = billStateT(t, b.status, Number(b.total), Number(b.outstanding), b.due_date);
  // Three-way check: billed quantity vs accepted at the warehouse, billed rate vs order rate.
  const issues = d.lines.flatMap((l) => {
    if (!l.order_line_id) return [];
    const out: string[] = [];
    if (Number(l.billed_all) > Number(l.accepted) + 1e-9) out.push(t('purchasing.billedMore', { name: l.description, billed: fmtQty(l.billed_all), accepted: fmtQty(l.accepted) }));
    if (l.po_rate !== null && Number(l.rate) > Number(l.po_rate) + 0.005) out.push(t('purchasing.rateHigher', { name: l.description, rate: `₹${Number(l.rate)}`, po: `₹${Number(l.po_rate)}` }));
    return out;
  });
  const canPay = can(ctx.permissions, 'payments.record');
  const canManage = canPay || can(ctx.permissions, 'purchase.approve');
  return (
    <div className="w-full space-y-4">
      {(await searchParams).saved && <PostedToast text={t('purchasing.savedN', { no: b.number })} />}
      <PageHeader back={<BackLink href="/purchases?tab=bills">{t('nav:/purchases')}</BackLink>} title={t('purchasing.billN', { no: b.vendor_invoice_no })} icon="receipt" subtitle={`${b.vendor} · ${b.number} · FY ${fiscalYear(b.invoice_date)}`} action={<Badge tone={tone}>{label}</Badge>} />
      <div className="flex flex-wrap gap-2 print:hidden"><DocumentButtons href={printHref('vendor-bill', id)} title={t('purchasing.billN', { no: b.number })} /></div>
      {b.status === 'disputed' && <Alert title={t('purchasing.disputed')}>{b.status_note}</Alert>}
      {b.status === 'cancelled' && <Alert tone="blue" title={t('purchasing.pr.cancelled')}>{b.status_note}</Alert>}
      {issues.length > 0 && <Alert tone="amber" title={t('purchasing.checkBeforePay')}>{issues.map((x) => <span key={x} className="block">{x}</span>)}</Alert>}

      <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2 lg:grid-cols-4">
        <Card><p className="text-sm text-muted">{t('purchasing.billTotal')}</p><p className="font-display text-xl font-extrabold text-brand-800">{inr2(b.total)}</p></Card>
        <Card><p className="text-sm text-muted">{t('purchasing.paidSettled')}</p><p className="font-display text-xl font-extrabold text-emerald-700">{inr2(b.settled)}</p></Card>
        <Card><p className="text-sm text-muted">{t('purchasing.c.pending')}</p><p className={`font-display text-xl font-extrabold ${Number(b.outstanding) > 0 ? 'text-red-700' : 'text-brand-800'}`}>{inr2(b.outstanding)}</p></Card>
        <Card><p className="text-sm text-muted">{t('purchasing.c.due')}</p><p className="font-display text-xl font-extrabold text-brand-800">{fmtDate(b.due_date, t.locale)}</p></Card>
      </div>

      <Card>
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <div><dt className="text-sm text-muted">{t('purchasing.f.vendor')}</dt><dd className="font-semibold"><Link href={`/vendors/${b.vendor_id}/ledger`} className="underline">{b.vendor}</Link></dd></div>
          <div><dt className="text-sm text-muted">{t('purchasing.f.billDate')}</dt><dd className="font-semibold">{fmtDate(b.invoice_date, t.locale)}</dd></div>
          {b.po && <div><dt className="text-sm text-muted">{t('purchasing.c.order')}</dt><dd className="font-semibold"><Link href={`/purchases/orders/${b.order_id}`} className="underline">{b.po}</Link></dd></div>}
          <div><dt className="text-sm text-muted">{t('purchasing.entered')}</dt><dd className="font-semibold">{fmtDateTime(b.created_at, t.locale)} · {b.by ?? '—'}</dd></div>
          {b.document_id && <div><dt className="text-sm text-muted">{t('purchasing.billCopy')}</dt><dd className="font-semibold"><a href={`/api/v1/documents/${b.document_id}`} target="_blank" rel="noopener noreferrer" className="underline">{t('common.open')}</a> <PreviewButton compact href={`/api/v1/documents/${b.document_id}`} kind={kindOf(b.doc_mime ?? '')} title={`${t('purchasing.billCopy')} · ${b.vendor_invoice_no}`} /></dd></div>}
          {b.notes && <div className="sm:col-span-2 lg:col-span-4"><dt className="text-sm text-muted">{t('purchasing.f.note')}</dt><dd className="[overflow-wrap:anywhere]">{b.notes}</dd></div>}
        </dl>
      </Card>

      <section>
        <SectionTitle>{t('purchasing.c.items')}</SectionTitle>
        <ResponsiveList rows={d.lines} empty={t('purchasing.noItemsDot')}
          mobileRow={(l) => ({ title: l.description, sub: `${fmtQty(l.qty)} ${l.unit ?? ''} × ₹${Number(l.rate)} · ${l.gst_rate}% GST`, value: inr2(Number(l.taxable) + Number(l.tax)) })}
          columns={[
            { label: t('purchasing.c.item'), primary: true, cell: (l) => l.description },
            { label: t('common.qty'), align: 'right', cell: (l) => `${fmtQty(l.qty)} ${l.unit ?? ''}` },
            { label: t('purchasing.c.rate'), align: 'right', cell: (l) => `₹${Number(l.rate)}` },
            { label: t('purchasing.c.taxable'), align: 'right', cell: (l) => inr2(l.taxable) },
            { label: 'GST', align: 'right', cell: (l) => `${l.gst_rate}% · ${inr2(l.tax)}` },
            { label: t('common.amount'), align: 'right', cell: (l) => inr2(Number(l.taxable) + Number(l.tax)) },
          ]} />
        <Card className="mt-3">
          <dl className="ml-auto max-w-xs space-y-1 text-sm">
            <div className="flex justify-between"><dt className="text-muted">{t('purchasing.c.taxable')}</dt><dd>{inr2(b.subtotal)}</dd></div>
            {b.tax_type === 'intra' ? <><div className="flex justify-between"><dt className="text-muted">CGST</dt><dd>{inr2(b.cgst)}</dd></div><div className="flex justify-between"><dt className="text-muted">SGST</dt><dd>{inr2(b.sgst)}</dd></div></>
              : <div className="flex justify-between"><dt className="text-muted">IGST</dt><dd>{inr2(b.igst)}</dd></div>}
            {Number(b.other_charges) > 0 && <div className="flex justify-between"><dt className="text-muted">{t('purchasing.f.freight')}</dt><dd>{inr2(b.other_charges)}</dd></div>}
            {Number(b.round_off) !== 0 && <div className="flex justify-between"><dt className="text-muted">{t('purchasing.f.roundOff')}</dt><dd>{inr2(b.round_off)}</dd></div>}
            <div className="flex justify-between border-t border-line pt-1 font-display text-lg font-bold text-brand-800"><dt>{t('common.total')}</dt><dd>{inr2(b.total)}</dd></div>
          </dl>
        </Card>
      </section>

      <div className="flex flex-wrap gap-2">
        {canPay && b.status !== 'cancelled' && Number(b.outstanding) > 0 && <LinkButton href={`/payments/new?vendor=${b.vendor_id}&bill=${b.id}`} variant="accent" icon="wallet">{t('purchasing.recordPayment')}</LinkButton>}
        {canManage && b.status !== 'cancelled' && Number(b.outstanding) > 0 && <LinkButton href={`/payments/notes/new?vendor=${b.vendor_id}&bill=${b.id}`} variant="secondary" icon="receipt">{t('purchasing.debitCredit')}</LinkButton>}
      </div>
      {d.advance > 0 && Number(b.outstanding) > 0 && b.status !== 'cancelled' && <Alert tone="blue">{t('purchasing.advanceHint', { name: b.vendor, amount: inr2(d.advance) })} <Link href={`/vendors/${b.vendor_id}/ledger`} className="font-semibold underline">{t('purchasing.vendorLedger')}</Link></Alert>}

      <section>
        <SectionTitle>{t('purchasing.paymentsAgainst')}</SectionTitle>
        <Settlements rows={d.allocs} back={`/purchases/bills/${b.id}`} canUndo={canPay} empty={t('purchasing.nothingPaid')} />
      </section>

      {canManage && b.status !== 'cancelled' && (
        <Card>
          <SectionTitle>{t('purchasing.problemBill')}</SectionTitle>
          <DecisionForm action={billStatusAction} hidden={{ id: b.id }} field="op" notePlaceholder={t('purchasing.whatWrong')}
            decisions={[
              ...(b.status === 'open' ? [{ value: 'dispute', label: t('purchasing.markDisputed'), variant: 'secondary' as const }] : [{ value: 'resolve', label: t('purchasing.disputeSolved'), variant: 'primary' as const }]),
              ...(Number(b.settled) === 0 ? [{ value: 'cancel', label: t('purchasing.cancelBill'), variant: 'danger' as const, confirm: t('purchasing.cancelBillQ') }] : []),
            ]} />
        </Card>
      )}
    </div>
  );
}
