import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { allocateAction, decidePaymentAction, paymentStatusAction } from '@/app/actions/payments';
import { AllocateForm, DecisionForm } from '@/components/purchase-forms';
import { Settlements, toSettlement } from '@/components/settlements';
import { PostedToast } from '@/components/stock-forms';
import { DocumentButtons, PreviewButton } from '@/components/preview';
import { kindOf } from '@/lib/preview-kind';
import { Alert, Badge, BackLink, Card, PageHeader, SectionTitle, fmtDate, fmtDateTime, inr2 } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { printHref } from '@/lib/print-docs';
import { can } from '@/lib/permissions';
import { PAYMENT_STATUS, methodsT, openBills, payLabel } from '@/lib/purchasing';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('purchasing.payment') };
}

export default async function PaymentPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string; skipped?: string }> }) {
  const ctx = await requireTenant('payments.view', 'payments');
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const sp = await searchParams;
  const d = await withTenant(ctx, async (tx) => {
    const [p] = await tx`SELECT p.*, b.allocated, b.unallocated, v.name AS vendor, u.full_name AS by, pd.mime_type AS proof_mime FROM vendor_payments p
      JOIN vendor_payment_balances b ON b.payment_id = p.id JOIN vendors v ON v.id = p.vendor_id LEFT JOIN users u ON u.id = p.created_by LEFT JOIN documents pd ON pd.id = p.proof_document_id WHERE p.id = ${id}`;
    if (!p) return null;
    const allocs = await tx`SELECT a.*, u.full_name AS by, i.number || ' · ' || i.vendor_invoice_no AS doc_no, i.id AS doc_id, '/purchases/bills/' || i.id AS doc_href,
        EXISTS (SELECT 1 FROM payment_allocations r WHERE r.reverses_id = a.id) AS reversed
      FROM payment_allocations a JOIN purchase_invoices i ON i.id = a.invoice_id LEFT JOIN users u ON u.id = a.created_by WHERE a.payment_id = ${id} ORDER BY a.created_at`;
    const approval = await tx`SELECT a.decision, a.note, a.decided_at, u.full_name FROM approvals a JOIN users u ON u.id = a.decided_by WHERE a.doc_type = 'vendor_payment' AND a.doc_id = ${id}`;
    const bills = Number(p.unallocated) > 0 ? await openBills(tx, p.vendor_id) : [];
    return { p, allocs: allocs.map(toSettlement), approval: approval[0], bills };
  });
  if (!d) notFound();
  const { p } = d;
  const t = await getT();
  const tone = PAYMENT_STATUS[p.status][1];
  const label = payLabel(t, p.status);
  const canApprove = p.status === 'pending_approval' && can(ctx.permissions, 'payments.approve') && p.created_by !== ctx.userId;
  const canRecord = can(ctx.permissions, 'payments.record');
  return (
    <div className="w-full space-y-4">
      {sp.saved && <PostedToast text={t('purchasing.savedN', { no: p.number })} />}
      <PageHeader back={<BackLink href="/payments?tab=payments">{t('nav:/payments')}</BackLink>} title={p.number} icon="wallet" subtitle={`${p.kind === 'refund' ? t('purchasing.refundFrom', { name: p.vendor }) : t('purchasing.paidTo', { name: p.vendor })} · ${fmtDate(p.paid_on, t.locale)}`} action={<Badge tone={tone}>{label}</Badge>} />
      <div className="flex flex-wrap gap-2 print:hidden"><DocumentButtons href={printHref('vendor-payment', id)} title={`Voucher ${p.number}`} /></div>
      {p.status === 'pending_approval' && <Alert tone="amber" title={t('purchasing.pr.submitted')}>{t('purchasing.payNotCount', { name: p.by ?? t('purchasing.theRecorder') })}</Alert>}
      {sp.skipped && <Alert tone="amber">{t('purchasing.skippedSettle', { n: sp.skipped })}</Alert>}
      {['bounced', 'reversed', 'rejected'].includes(p.status) && <Alert title={label}>{p.status_note} {p.status !== 'rejected' && t('purchasing.settleUndone')}</Alert>}
      <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-3">
        <Card><p className="text-sm text-muted">{t('common.amount')}</p><p className="font-display text-xl font-extrabold text-brand-800">{inr2(p.amount)}</p></Card>
        <Card><p className="text-sm text-muted">{t('purchasing.againstBillsL')}</p><p className="font-display text-xl font-extrabold text-emerald-700">{inr2(p.allocated)}</p></Card>
        <Card><p className="text-sm text-muted">{t('purchasing.advanceUnused')}</p><p className="font-display text-xl font-extrabold text-saffron-700">{inr2(p.unallocated)}</p></Card>
      </div>
      <Card>
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <div><dt className="text-sm text-muted">{t('purchasing.f.vendor')}</dt><dd className="font-semibold"><Link href={`/vendors/${p.vendor_id}/ledger`} className="underline">{p.vendor}</Link></dd></div>
          <div><dt className="text-sm text-muted">{t('purchasing.method')}</dt><dd className="font-semibold">{methodsT(t)[p.method] ?? p.method}</dd></div>
          <div><dt className="text-sm text-muted">{t('purchasing.reference')}</dt><dd className="font-semibold">{p.reference ?? '—'}</dd></div>
          <div><dt className="text-sm text-muted">{t('purchasing.recorded')}</dt><dd className="font-semibold">{fmtDateTime(p.created_at, t.locale)} · {p.by ?? '—'}</dd></div>
          {d.approval && <div><dt className="text-sm text-muted">{d.approval.decision === 'approved' ? t('purchasing.approvedBy') : t('purchasing.rejectedBy')}</dt><dd className="font-semibold">{d.approval.full_name} · {fmtDateTime(d.approval.decided_at, t.locale)}</dd></div>}
          {p.proof_document_id && <div><dt className="text-sm text-muted">{t('purchasing.proofL')}</dt><dd className="font-semibold"><a href={`/api/v1/documents/${p.proof_document_id}`} target="_blank" rel="noopener noreferrer" className="underline">{t('common.open')}</a> <PreviewButton compact href={`/api/v1/documents/${p.proof_document_id}`} kind={kindOf(p.proof_mime ?? '')} title={`${t('purchasing.proofL')} · ${p.number}`} /></dd></div>}
          {p.notes && <div className="sm:col-span-2 lg:col-span-4"><dt className="text-sm text-muted">{t('purchasing.f.note')}</dt><dd className="[overflow-wrap:anywhere]">{p.notes}</dd></div>}
        </dl>
      </Card>
      <section>
        <SectionTitle>{t('purchasing.billsSettled')}</SectionTitle>
        <Settlements rows={d.allocs} back={`/payments/${p.id}`} canUndo={canRecord && p.status === 'posted'} empty={p.status === 'pending_approval' ? t('purchasing.settledOnceApproved') : t('purchasing.notAgainstAny')} />
      </section>
      {canRecord && p.status === 'posted' && Number(p.unallocated) > 0 && d.bills.length > 0 && (
        <Card><SectionTitle>{t('purchasing.useAdvance')}</SectionTitle>
          <AllocateForm action={allocateAction} bills={d.bills} available={Number(p.unallocated)} hidden={{ paymentId: p.id, back: `/payments/${p.id}` }} /></Card>
      )}
      {canApprove && (
        <Card><SectionTitle>{t('purchasing.yourDecision')}</SectionTitle>
          <DecisionForm action={decidePaymentAction} hidden={{ id: p.id }} decisions={[
            { value: 'approved', label: t('purchasing.approvePayment'), variant: 'primary', confirm: t('purchasing.approvePayQ', { amount: inr2(p.amount), name: p.vendor }) },
            { value: 'rejected', label: t('purchasing.reject'), variant: 'danger', confirm: t('purchasing.rejectPayQ') },
          ]} /></Card>
      )}
      {p.status === 'posted' && p.kind === 'payment' && (canRecord || can(ctx.permissions, 'payments.approve')) && (
        <Card><SectionTitle>{t('purchasing.payFailed')}</SectionTitle>
          <p className="mb-3 text-sm text-muted">{t('purchasing.nothingDeleted')}</p>
          <DecisionForm action={paymentStatusAction} hidden={{ id: p.id }} field="status" notePlaceholder={t('purchasing.whatHappened')} decisions={[
            ...(p.method === 'cheque' ? [{ value: 'bounced', label: t('purchasing.chequeBounced'), variant: 'danger' as const, confirm: t('purchasing.chequeBouncedQ') }] : []),
            ...(can(ctx.permissions, 'payments.approve') ? [{ value: 'reversed', label: t('purchasing.reversePayment'), variant: 'secondary' as const, confirm: t('purchasing.reversePayQ') }] : []),
          ]} /></Card>
      )}
    </div>
  );
}
