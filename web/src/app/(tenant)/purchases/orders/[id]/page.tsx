import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { decideOrderAction, orderStatusAction } from '@/app/actions/purchasing';
import { ResponsiveList } from '@/components/list';
import { DecisionForm } from '@/components/purchase-forms';
import { PostedToast } from '@/components/stock-forms';
import { DocumentButtons } from '@/components/preview';
import { Alert, Badge, BackLink, Card, LinkButton, PageHeader, SectionTitle, fmtDate, fmtDateTime, inputClass, inr2 } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { printHref } from '@/lib/print-docs';
import { can, PURCHASING } from '@/lib/permissions';
import { PO_STATUS, poLabel } from '@/lib/purchasing';
import { billStateT } from '@/lib/franchise';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';
import { fmtQty } from '@/lib/units';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('purchasing.order') };
}

export default async function OrderPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  const ctx = await requireTenant(PURCHASING, 'purchases');
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const d = await withTenant(ctx, async (tx) => {
    const [o] = await tx`SELECT o.*, v.name AS vendor, v.mobile AS vendor_mobile, v.gstin AS vendor_gstin, w.name AS warehouse, u.full_name AS by, r.number AS request_no
      FROM purchase_orders o JOIN vendors v ON v.id = o.vendor_id JOIN warehouses w ON w.id = o.warehouse_id LEFT JOIN users u ON u.id = o.created_by
      LEFT JOIN purchase_requests r ON r.id = o.request_id WHERE o.id = ${id}`;
    if (!o) return null;
    const lines = await tx`SELECT l.id, l.line_no, p.id AS product_id, p.name, un.code AS unit, l.qty, l.rate, l.gst_rate, l.cancelled_qty,
        coalesce((SELECT sum(g.accepted_qty) FROM goods_receipt_lines g WHERE g.order_line_id = l.id), 0) AS accepted,
        coalesce((SELECT sum(g.rejected_qty) FROM goods_receipt_lines g WHERE g.order_line_id = l.id), 0) AS rejected
      FROM purchase_order_lines l JOIN products p ON p.id = l.product_id JOIN units un ON un.id = l.unit_id WHERE l.order_id = ${id} ORDER BY l.line_no`;
    const approvals = await tx`SELECT a.level, a.decision, a.note, a.decided_at, a.decided_by, u.full_name FROM approvals a JOIN users u ON u.id = a.decided_by
      WHERE a.doc_type = 'purchase_order' AND a.doc_id = ${id} ORDER BY a.level`;
    const receipts = await tx`SELECT id, number, received_on, challan_no FROM goods_receipts WHERE order_id = ${id} ORDER BY created_at`;
    const bills = await tx`SELECT i.id, i.number, i.vendor_invoice_no, i.total, i.status, i.due_date, b.outstanding FROM purchase_invoices i
      JOIN purchase_invoice_balances b ON b.invoice_id = i.id WHERE i.order_id = ${id} ORDER BY i.created_at`;
    return { o, lines, approvals, receipts, bills };
  });
  if (!d) notFound();
  const { o } = d;
  const t = await getT();
  const tone = PO_STATUS[o.status][1];
  const label = poLabel(t, o.status);
  const open = ['approved', 'sent', 'partly_received'].includes(o.status);
  const approvedBy = new Set(d.approvals.map((a) => a.full_name));
  const canApprove = o.status === 'pending_approval' && can(ctx.permissions, 'purchase.approve') && o.created_by !== ctx.userId
    && !d.approvals.some((a) => a.decided_by === ctx.userId);
  const canEdit = can(ctx.permissions, 'purchase.request') || can(ctx.permissions, 'purchase.approve');
  const waText = encodeURIComponent(`Purchase order ${o.number} from us: ${d.lines.map((l) => `${l.name} ${fmtQty(l.qty)} ${l.unit}`).join(', ')}. Total ${inr2(o.total)}. Deliver to ${o.warehouse}${o.expected_date ? ` by ${fmtDate(o.expected_date)}` : ''}.`);
  const waNumber = String(o.vendor_mobile ?? '').replace(/\D/g, '').slice(-10);

  return (
    <div className="w-full space-y-4">
      {(await searchParams).saved && <PostedToast text={t('purchasing.savedN', { no: o.number })} />}
      <PageHeader back={<BackLink href="/purchases?tab=orders">{t('nav:/purchases')}</BackLink>} title={o.number} icon="cart" subtitle={`${o.vendor} · ${fmtDate(o.order_date, t.locale)} · ${o.by ?? '—'}`} action={<Badge tone={tone}>{label}</Badge>} />
      <div className="flex flex-wrap gap-2 print:hidden"><DocumentButtons href={printHref('purchase-order', id)} title={`${t('purchasing.order')} ${o.number}`} /></div>
      {o.status === 'pending_approval' && <Alert tone="amber" title={o.approvals_needed - d.approvals.length === 1 ? t('purchasing.needsOne') : t('purchasing.needsN', { n: o.approvals_needed - d.approvals.length })}>
        {o.approvals_needed === 2 ? t('purchasing.largeOrder') : t('purchasing.approverNotMaker')}</Alert>}
      {o.status_note && ['cancelled', 'closed', 'rejected'].includes(o.status) && <Alert tone="blue" title={label}>{o.status_note}</Alert>}

      <Card>
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <div><dt className="text-sm text-muted">{t('purchasing.f.vendor')}</dt><dd className="font-semibold"><Link href={`/vendors/${o.vendor_id}`} className="underline decoration-brand-200 underline-offset-4">{o.vendor}</Link></dd></div>
          <div><dt className="text-sm text-muted">{t('purchasing.f.deliverTo')}</dt><dd className="font-semibold">{o.warehouse}</dd></div>
          <div><dt className="text-sm text-muted">{t('purchasing.c.expected')}</dt><dd className="font-semibold">{o.expected_date ? fmtDate(o.expected_date, t.locale) : t('purchasing.notSet')}</dd></div>
          <div><dt className="text-sm text-muted">{t('purchasing.credit')}</dt><dd className="font-semibold">{t('purchasing.daysN', { n: o.payment_terms_days })}</dd></div>
          {o.request_no && <div><dt className="text-sm text-muted">{t('purchasing.fromRequestL')}</dt><dd className="font-semibold"><Link href={`/purchases/requests/${o.request_id}`} className="underline">{o.request_no}</Link></dd></div>}
          {o.vendor_ref && <div><dt className="text-sm text-muted">{t('purchasing.vendorConfirmation')}</dt><dd className="font-semibold">{o.vendor_ref} <span className="text-sm font-normal text-muted">{fmtDateTime(o.confirmed_at, t.locale)}</span></dd></div>}
          <div><dt className="text-sm text-muted">GST</dt><dd className="font-semibold">{o.tax_type === 'intra' ? 'CGST + SGST' : 'IGST'}</dd></div>
          {o.notes && <div className="sm:col-span-2 lg:col-span-4"><dt className="text-sm text-muted">{t('purchasing.f.note')}</dt><dd className="[overflow-wrap:anywhere]">{o.notes}</dd></div>}
        </dl>
      </Card>

      <section>
        <SectionTitle>{t('purchasing.c.items')}</SectionTitle>
        <ResponsiveList rows={d.lines} href={(l) => `/products/${l.product_id}`} empty={t('purchasing.noItemsDot')}
          mobileRow={(l) => { const left = Number(l.qty) - Number(l.cancelled_qty) - Number(l.accepted); return { title: l.name, sub: `${fmtQty(l.qty)} ${l.unit} × ₹${Number(l.rate)} · ${l.gst_rate}% GST`, value: inr2(Number(l.qty) * Number(l.rate)),
            badge: left <= 0 ? <Badge tone="green">{t('purchasing.c.received')}</Badge> : Number(l.accepted) > 0 ? <Badge tone="amber">{t('purchasing.openN', { qty: fmtQty(left) })}</Badge> : null }; }}
          columns={[
            { label: t('purchasing.c.item'), primary: true, cell: (l) => l.name },
            { label: t('purchasing.c.ordered'), align: 'right', cell: (l) => `${fmtQty(l.qty)} ${l.unit}` },
            { label: t('purchasing.c.rate'), align: 'right', cell: (l) => `₹${Number(l.rate)}` },
            { label: 'GST', align: 'right', cell: (l) => `${l.gst_rate}%` },
            { label: t('common.amount'), align: 'right', cell: (l) => inr2(Number(l.qty) * Number(l.rate)) },
            { label: t('purchasing.c.accepted'), align: 'right', cell: (l) => fmtQty(l.accepted) },
            { label: t('purchasing.f.rejected'), align: 'right', cell: (l) => Number(l.rejected) ? <span className="text-red-700">{fmtQty(l.rejected)}</span> : '—' },
            { label: t('purchasing.pr.cancelled'), align: 'right', cell: (l) => Number(l.cancelled_qty) ? fmtQty(l.cancelled_qty) : '—' },
            { label: t('purchasing.c.open'), badge: true, cell: (l) => { const left = Number(l.qty) - Number(l.cancelled_qty) - Number(l.accepted); return left <= 0 ? <Badge tone="green">{t('purchasing.done')}</Badge> : <Badge tone="amber">{fmtQty(left)} {l.unit}</Badge>; } },
          ]} />
        <Card className="mt-3">
          <dl className="ml-auto max-w-xs space-y-1 text-sm">
            <div className="flex justify-between"><dt className="text-muted">{t('purchasing.c.taxable')}</dt><dd>{inr2(o.subtotal)}</dd></div>
            <div className="flex justify-between"><dt className="text-muted">GST</dt><dd>{inr2(o.tax_total)}</dd></div>
            <div className="flex justify-between border-t border-line pt-1 font-display text-lg font-bold text-brand-800"><dt>{t('common.total')}</dt><dd>{inr2(o.total)}</dd></div>
          </dl>
        </Card>
      </section>

      <div className="flex flex-wrap gap-2 print:hidden">
        {open && can(ctx.permissions, 'purchase.receive') && <LinkButton href={`/purchases/receipts/new?order=${o.id}`} variant="accent" icon="truck">{t('purchasing.receiveGoods')}</LinkButton>}
        {['partly_received', 'received', 'closed', 'sent', 'approved'].includes(o.status) && (can(ctx.permissions, 'payments.record') || can(ctx.permissions, 'purchase.approve'))
          && <LinkButton href={`/purchases/bills/new?order=${o.id}`} variant="secondary" icon="receipt">{t('purchasing.enterVendorBill')}</LinkButton>}
        {o.status !== 'pending_approval' && waNumber.length === 10 && <a href={`https://wa.me/91${waNumber}?text=${waText}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-12 items-center justify-center gap-2 rounded-full border border-emerald-300 bg-emerald-50 px-5 font-semibold text-emerald-800 active:scale-[0.97]">{t('purchasing.shareWa')}</a>}
      </div>

      {d.approvals.length > 0 && (
        <section>
          <SectionTitle>{t('purchasing.approvals')}</SectionTitle>
          <Card className="p-0 sm:p-0"><ul className="divide-y divide-line">
            {d.approvals.map((a) => (
              <li key={a.level} className="flex items-start justify-between gap-3 px-4 py-3">
                <span className="min-w-0"><span className="font-semibold">{t('purchasing.level', { n: a.level })} · {a.full_name}</span><span className="block text-sm text-muted">{fmtDateTime(a.decided_at, t.locale)}{a.note ? ` · ${a.note}` : ''}</span></span>
                <Badge tone={a.decision === 'approved' ? 'green' : 'red'}>{a.decision === 'approved' ? t('purchasing.pr.approved') : t('purchasing.pr.rejected')}</Badge>
              </li>
            ))}
          </ul></Card>
        </section>
      )}
      {(d.receipts.length > 0 || d.bills.length > 0) && (
        <section className="grid gap-4 md:grid-cols-2">
          <div><SectionTitle>{t('purchasing.tab.receipts')}</SectionTitle>
            <Card className="p-0 sm:p-0"><ul className="divide-y divide-line">
              {d.receipts.length === 0 && <li className="px-4 py-3 text-muted">{t('purchasing.nothingReceived')}</li>}
              {d.receipts.map((g) => <li key={g.id}><Link href={`/purchases/receipts/${g.id}`} className="block px-4 py-3 hover:bg-saffron-50/50"><span className="font-semibold">{g.number}</span><span className="block text-sm text-muted">{fmtDate(g.received_on, t.locale)}{g.challan_no ? ` · ${t('purchasing.challanN', { no: g.challan_no })}` : ''}</span></Link></li>)}
            </ul></Card></div>
          <div><SectionTitle>{t('purchasing.tab.bills')}</SectionTitle>
            <Card className="p-0 sm:p-0"><ul className="divide-y divide-line">
              {d.bills.length === 0 && <li className="px-4 py-3 text-muted">{t('purchasing.noBillYet')}</li>}
              {d.bills.map((b) => { const [l, bt] = billStateT(t, b.status, Number(b.total), Number(b.outstanding), b.due_date); return (
                <li key={b.id}><Link href={`/purchases/bills/${b.id}`} className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-saffron-50/50">
                  <span className="min-w-0"><span className="font-semibold">{b.vendor_invoice_no}</span><span className="block text-sm text-muted">{b.number} · {inr2(b.total)}</span></span><Badge tone={bt}>{l}</Badge></Link></li>); })}
            </ul></Card></div>
        </section>
      )}

      {canApprove && (
        <Card className="print:hidden">
          <SectionTitle>{t('purchasing.yourDecision')}</SectionTitle>
          {approvedBy.size > 0 && <p className="mb-3 text-sm text-muted">{t('purchasing.alreadyApprovedBy', { names: [...approvedBy].join(', ') })}</p>}
          <DecisionForm action={decideOrderAction} hidden={{ id: o.id }} decisions={[
            { value: 'approved', label: t('purchasing.approve'), variant: 'primary' },
            { value: 'rejected', label: t('purchasing.reject'), variant: 'danger', confirm: t('purchasing.rejectOrderQ') },
          ]} />
        </Card>
      )}
      {canEdit && ['approved', 'sent', 'partly_received', 'pending_approval'].includes(o.status) && (
        <Card className="print:hidden">
          <SectionTitle>{t('purchasing.orderStatus')}</SectionTitle>
          <DecisionForm action={orderStatusAction} hidden={{ id: o.id }} field="op" notePlaceholder={t('purchasing.reasonCancel')}
            extra={open ? <input name="vendorRef" maxLength={60} aria-label={t('purchasing.vendorConfNo')} placeholder={t('purchasing.vendorConfPh')} className={inputClass()} /> : undefined}
            decisions={[
              ...(o.status === 'approved' ? [{ value: 'send', label: t('purchasing.markSent'), variant: 'primary' as const }] : []),
              ...(open ? [{ value: 'confirm', label: t('purchasing.vendorConfirmed'), variant: 'secondary' as const }] : []),
              { value: 'cancel', label: o.status === 'partly_received' ? t('purchasing.closeOpen') : t('purchasing.cancelOrder'), variant: 'danger' as const,
                confirm: o.status === 'partly_received' ? t('purchasing.closeOpenQ') : t('purchasing.cancelOrderQ') },
            ]} />
        </Card>
      )}
    </div>
  );
}
