import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { attachExpenseBillAction, decideExpenseAction } from '@/app/actions/expenses';
import { DecisionForm } from '@/components/purchase-forms';
import { PreviewButton } from '@/components/preview';
import { Documents } from '@/components/uploads';
import { kindOf } from '@/lib/preview-kind';
import { PostedToast } from '@/components/stock-forms';
import { Alert, Badge, BackLink, Card, PageHeader, SectionTitle, fmtDate, fmtDateTime, inr2 } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { EXPENSE_METHODS, EXPENSE_STATUS, canAttachBill, expenseScope } from '@/lib/expenses';
import { methodLabel } from '@/lib/franchise';
import { getT } from '@/lib/i18n/server';
import { can } from '@/lib/permissions';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('finance.exp.one') };
}

export default async function ExpensePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  const ctx = await requireTenant(undefined, 'expenses');
  const p = ctx.permissions;
  if (!can(p, 'expenses.record') && !can(p, 'expenses.approve')) redirect('/no-access');
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const sp = await searchParams;
  const t = await getT();
  const e = await withTenant(ctx, async (tx) => {
    const [r] = await tx`
      SELECT e.*, c.name AS category, coalesce(o.name, w.name, 'Head office') AS place,
             u.full_name AS by, du.full_name AS decided_name, ru.full_name AS reversed_name, re.name AS recurring_name, bd.mime_type AS bill_mime
      FROM expenses e JOIN expense_categories c ON c.id = e.category_id
      LEFT JOIN outlets o ON o.id = e.outlet_id LEFT JOIN warehouses w ON w.id = e.warehouse_id
      LEFT JOIN users u ON u.id = e.created_by LEFT JOIN users du ON du.id = e.decided_by LEFT JOIN users ru ON ru.id = e.reversed_by
      LEFT JOIN recurring_expenses re ON re.id = e.recurring_id LEFT JOIN documents bd ON bd.id = e.bill_document_id
      WHERE e.id = ${id} AND ${expenseScope(tx, ctx)}`;
    return r && Object.assign(r, { canAttach: await canAttachBill(tx, ctx, id) });
  });
  if (!e) notFound();
  const tone = EXPENSE_STATUS[e.status][1];
  const label = t.dyn(`finance.exp.status.${e.status}`, EXPENSE_STATUS[e.status][0]);
  const mine = e.created_by === ctx.userId;
  const checker = can(p, 'expenses.approve') && !mine;
  return (
    <div className="w-full space-y-4">
      {sp.saved && <PostedToast text={t(e.status === 'approved' ? 'finance.exp.savedApproved' : 'finance.exp.savedSent', { number: e.number })} />}
      <PageHeader back={<BackLink href="/expenses">{t('finance.exp.title')}</BackLink>} title={e.number} icon="receipt" subtitle={`${e.category} · ${e.place} · ${fmtDate(e.expense_date, t.locale)}`}
        action={<Badge tone={tone}>{label}</Badge>} />
      {e.status === 'pending' && mine && <Alert tone="amber" title={t('finance.exp.status.pending')}>{t('finance.exp.ownBody')}</Alert>}
      {e.status === 'rejected' && <Alert title={t('finance.exp.status.rejected')}>{e.decision_note}</Alert>}
      {e.status === 'reversed' && <Alert tone="blue" title={t('finance.exp.status.reversed')}>{e.reversal_note} {t('finance.exp.reversedBody')}</Alert>}
      <div className="grid grid-cols-2 gap-3">
        <Card><p className="text-sm text-muted">{t('finance.exp.amountPaid')}</p><p className="font-display text-xl font-extrabold text-brand-800">{inr2(e.amount)}</p></Card>
        <Card><p className="text-sm text-muted">{t('finance.exp.gstInside')}</p><p className="font-display text-xl font-extrabold text-brand-800">{inr2(e.gst_amount)}</p></Card>
      </div>
      <Card>
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <div><dt className="text-sm text-muted">{t('finance.exp.col.paidTo')}</dt><dd className="font-semibold [overflow-wrap:anywhere]">{e.paid_to}</dd></div>
          <div><dt className="text-sm text-muted">{t('finance.exp.paidBy')}</dt><dd className="font-semibold">{methodLabel(t, e.payment_method, EXPENSE_METHODS[e.payment_method] ?? e.payment_method)}{e.reference ? ` · ${e.reference}` : ''}</dd></div>
          <div><dt className="text-sm text-muted">{t('finance.exp.recorded')}</dt><dd className="font-semibold">{fmtDateTime(e.created_at, t.locale)} · {e.by ?? (e.recurring_name ? t('finance.exp.monthlyOf', { name: e.recurring_name }) : t('common.system'))}</dd></div>
          <div><dt className="text-sm text-muted">{t('finance.exp.bill')}</dt><dd className="font-semibold">{e.bill_document_id
            ? <a href={`/api/v1/documents/${e.bill_document_id}`} target="_blank" rel="noopener noreferrer" className="underline">{t('finance.exp.openPhoto')}</a> : t('finance.exp.noPhoto')}{e.bill_document_id && <> <PreviewButton compact href={`/api/v1/documents/${e.bill_document_id}`} kind={kindOf(e.bill_mime ?? '')} title={t('finance.exp.billTitle', { number: e.number })} /></>}</dd></div>
          {e.decided_at && <div><dt className="text-sm text-muted">{e.status === 'rejected' ? t('finance.exp.rejectedBy') : t('finance.exp.approvedBy')}</dt>
            <dd className="font-semibold">{e.decided_name ?? t('finance.exp.automatic')} · {fmtDateTime(e.decided_at, t.locale)}</dd></div>}
          {e.reversed_at && <div><dt className="text-sm text-muted">{t('finance.exp.reversedBy')}</dt><dd className="font-semibold">{e.reversed_name} · {fmtDateTime(e.reversed_at, t.locale)}</dd></div>}
          {e.notes && <div className="sm:col-span-2 lg:col-span-4"><dt className="text-sm text-muted">{t('finance.exp.note')}</dt><dd className="[overflow-wrap:anywhere]">{e.notes}</dd></div>}
        </dl>
      </Card>
      {e.canAttach && (
        <Card><SectionTitle>{t('finance.exp.addBillPhoto')}</SectionTitle>
          <Documents action={attachExpenseBillAction.bind(null, e.id)} docs={[]} labels={['Bill']} canUpload /></Card>
      )}
      {checker && e.status === 'pending' && (
        <Card><SectionTitle>{t('finance.exp.approveQ')}</SectionTitle>
          <DecisionForm action={decideExpenseAction} hidden={{ id: e.id }} decisions={[
            { value: 'approved', label: t('finance.exp.approve'), variant: 'primary', confirm: t('finance.exp.approveConfirm', { amount: inr2(e.amount), name: e.paid_to }) },
            { value: 'rejected', label: t('finance.exp.reject'), variant: 'danger', confirm: t('finance.exp.rejectConfirm') },
          ]} /></Card>
      )}
      {checker && e.status === 'approved' && (
        <Card><SectionTitle>{t('finance.exp.mistake')}</SectionTitle>
          <p className="mb-3 text-sm text-muted">{t('finance.exp.mistakeBody')}</p>
          <DecisionForm action={decideExpenseAction} hidden={{ id: e.id }} notePlaceholder={t('finance.exp.reverseWhy')} decisions={[
            { value: 'reversed', label: t('finance.exp.reverse'), variant: 'danger', confirm: t('finance.exp.reverseConfirm', { number: e.number }) },
          ]} /></Card>
      )}
    </div>
  );
}
