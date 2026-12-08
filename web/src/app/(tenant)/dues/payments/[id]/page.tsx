import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { decideDuesPaymentAction } from '@/app/actions/franchise';
import { DecisionForm } from '@/components/purchase-forms';
import { Settlements, toSettlement } from '@/components/settlements';
import { PostedToast } from '@/components/stock-forms';
import { DocumentButtons, PreviewButton } from '@/components/preview';
import { kindOf } from '@/lib/preview-kind';
import { Alert, Badge, BackLink, Card, PageHeader, SectionTitle, fmtDate, fmtDateTime, inr2 } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { printHref } from '@/lib/print-docs';
import { methodLabel, paymentStatus } from '@/lib/franchise';
import { getT } from '@/lib/i18n/server';
import { can } from '@/lib/permissions';
import { PAYMENT_METHODS } from '@/lib/purchasing';
import { outletScope } from '@/lib/scope';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('dues.pay.detailTitle') };
}

export default async function DuesPaymentPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  const ctx = await requireTenant(undefined, 'franchise_ordering');
  const perms = ctx.permissions;
  if (!can(perms, 'payments.view') && !can(perms, 'orders.place')) redirect('/no-access');
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const sp = await searchParams;
  const t = await getT();
  const L = t.locale;
  const d = await withTenant(ctx, async (tx) => {
    const [p] = await tx`SELECT f.*, b.allocated, b.unallocated, o.name AS outlet, u.full_name AS by, su.full_name AS status_name, pd.mime_type AS proof_mime
      FROM franchise_payments f JOIN franchise_payment_balances b ON b.payment_id = f.id JOIN outlets o ON o.id = f.outlet_id
      LEFT JOIN users u ON u.id = f.created_by LEFT JOIN users su ON su.id = f.status_by LEFT JOIN documents pd ON pd.id = f.proof_document_id
      WHERE f.id = ${id} AND ${outletScope(tx, ctx)}`;
    if (!p) return null;
    const allocs = await tx`SELECT a.*, u.full_name AS by, i.number AS doc_no, i.id AS doc_id, '/dues/invoices/' || i.id AS doc_href,
        EXISTS (SELECT 1 FROM franchise_allocations r WHERE r.reverses_id = a.id) AS reversed
      FROM franchise_allocations a JOIN franchise_invoices i ON i.id = a.invoice_id LEFT JOIN users u ON u.id = a.created_by
      WHERE a.payment_id = ${id} ORDER BY a.created_at`;
    return { p, allocs: allocs.map(toSettlement) };
  });
  if (!d) notFound();
  const { p } = d;
  const [label, tone] = paymentStatus(t, p.status);
  const canRecord = can(perms, 'payments.record');
  return (
    <div className="w-full space-y-4">
      {sp.saved && <PostedToast text={p.status === 'pending' ? t('dues.pay.savedPending', { number: p.number }) : t('dues.pay.saved', { number: p.number })} />}
      <PageHeader back={<BackLink href={`/dues?tab=payments&outlet=${p.outlet_id}`}>{t('dues.back')}</BackLink>} title={p.number} icon="wallet" subtitle={t('dues.pay.sub', { outlet: p.outlet, date: fmtDate(p.paid_on, L) })} action={<Badge tone={tone}>{label}</Badge>} />
      <div className="flex flex-wrap gap-2 print:hidden"><DocumentButtons href={printHref('outlet-payment', id)} title={t('dues.pay.receipt', { number: p.number })} /></div>
      {p.status === 'pending' && <Alert tone="amber" title={t('dues.beingChecked')}>{t('dues.pay.beingCheckedBody')}</Alert>}
      {p.status === 'rejected' && <Alert title={t('orders.payStatus.rejected')}>{p.status_note}</Alert>}
      {p.status === 'bounced' && <Alert title={t('orders.payStatus.bounced')}>{p.status_note} {t('dues.pay.bouncedBody')}</Alert>}
      <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-3">
        <Card><p className="text-sm text-muted">{t('dues.pay.amount')}</p><p className="font-display text-xl font-extrabold text-brand-800">{inr2(p.amount)}</p></Card>
        <Card><p className="text-sm text-muted">{t('dues.pay.against')}</p><p className="font-display text-xl font-extrabold text-emerald-700">{inr2(p.allocated)}</p></Card>
        <Card><p className="text-sm text-muted">{t('dues.advance')}</p><p className="font-display text-xl font-extrabold text-saffron-700">{inr2(p.unallocated)}</p></Card>
      </div>
      <Card>
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <div><dt className="text-sm text-muted">{t('dues.pay.outlet')}</dt><dd className="font-semibold">
            {can(perms, 'payments.view') ? <Link href={`/dues/outlets/${p.outlet_id}`} className="underline">{p.outlet}</Link> : p.outlet}</dd></div>
          <div><dt className="text-sm text-muted">{t('dues.pay.method')}</dt><dd className="font-semibold">{methodLabel(t, p.method, PAYMENT_METHODS[p.method])}</dd></div>
          <div><dt className="text-sm text-muted">{t('dues.pay.reference')}</dt><dd className="font-semibold [overflow-wrap:anywhere]">{p.reference ?? '—'}</dd></div>
          <div><dt className="text-sm text-muted">{t('dues.pay.recorded')}</dt><dd className="font-semibold">{fmtDateTime(p.created_at, L)} · {p.by ?? '—'}</dd></div>
          {p.status_at && <div><dt className="text-sm text-muted">{t('dues.pay.statusBy', { status: label })}</dt><dd className="font-semibold">{p.status_name ?? '—'} · {fmtDateTime(p.status_at, L)}</dd></div>}
          {p.proof_document_id && <div><dt className="text-sm text-muted">{t('dues.pay.proof')}</dt><dd className="font-semibold"><a href={`/api/v1/documents/${p.proof_document_id}`} target="_blank" rel="noopener noreferrer" className="underline">{t('dues.pay.open')}</a> <PreviewButton compact href={`/api/v1/documents/${p.proof_document_id}`} kind={kindOf(p.proof_mime ?? '')} title={t('dues.pay.proofTitle', { number: p.number })} label={t('common.preview')} /></dd></div>}
          {p.notes && <div className="sm:col-span-2 lg:col-span-4"><dt className="text-sm text-muted">{t('dues.pay.note')}</dt><dd className="[overflow-wrap:anywhere]">{p.notes}</dd></div>}
        </dl>
      </Card>
      <section>
        <SectionTitle>{t('dues.pay.settled')}</SectionTitle>
        <Settlements rows={d.allocs} back={`/dues/payments/${p.id}`} canUndo={false}
          empty={p.status === 'pending' ? t('dues.pay.emptyPending') : p.status === 'posted' ? t('dues.pay.emptyPosted') : t('dues.pay.emptyOther')} />
      </section>
      {canRecord && p.status === 'pending' && (
        <Card><SectionTitle>{t('dues.pay.inBank')}</SectionTitle>
          <DecisionForm action={decideDuesPaymentAction} hidden={{ id: p.id }} notePlaceholder={t('dues.pay.notePh')} decisions={[
            { value: 'posted', label: t('dues.pay.yesReceived'), variant: 'primary', confirm: t('dues.pay.confirmReceived', { amount: inr2(p.amount), outlet: p.outlet }) },
            { value: 'rejected', label: t('dues.pay.notFound'), variant: 'danger', confirm: t('dues.pay.notFoundConfirm') },
          ]} /></Card>
      )}
      {p.status === 'posted' && can(perms, 'payments.approve') && p.method !== 'cash' && (
        <Card><SectionTitle>{t('dues.pay.bouncedQ')}</SectionTitle>
          <p className="mb-3 text-sm text-muted">{t('dues.pay.bouncedHint')}</p>
          <DecisionForm action={decideDuesPaymentAction} hidden={{ id: p.id }} notePlaceholder={t('dues.pay.bankReason')} decisions={[
            { value: 'bounced', label: t('dues.pay.markBounced'), variant: 'danger', confirm: t('dues.pay.markBouncedConfirm') },
          ]} /></Card>
      )}
    </div>
  );
}
