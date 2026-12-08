import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { allocateAction } from '@/app/actions/payments';
import { AllocateForm } from '@/components/purchase-forms';
import { Settlements, toSettlement } from '@/components/settlements';
import { PostedToast } from '@/components/stock-forms';
import { DocumentButtons } from '@/components/preview';
import { Badge, BackLink, Card, PageHeader, SectionTitle, fmtDate, fmtDateTime, inr2 } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { printHref } from '@/lib/print-docs';
import { can } from '@/lib/permissions';
import { openBills } from '@/lib/purchasing';
import { requireTenant } from '@/lib/session';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('purchasing.vendorNote') };
}

export default async function NotePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  const ctx = await requireTenant('payments.view', 'payments');
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const d = await withTenant(ctx, async (tx) => {
    const [n] = await tx`SELECT n.*, v.name AS vendor, u.full_name AS by, g.number AS receipt_no,
        n.amount - coalesce((SELECT sum(a.amount) FROM payment_allocations a WHERE a.note_id = n.id), 0) AS free
      FROM vendor_notes n JOIN vendors v ON v.id = n.vendor_id LEFT JOIN users u ON u.id = n.created_by LEFT JOIN goods_receipts g ON g.id = n.receipt_id WHERE n.id = ${id}`;
    if (!n) return null;
    const allocs = await tx`SELECT a.*, u.full_name AS by, i.number || ' · ' || i.vendor_invoice_no AS doc_no, i.id AS doc_id, '/purchases/bills/' || i.id AS doc_href,
        EXISTS (SELECT 1 FROM payment_allocations r WHERE r.reverses_id = a.id) AS reversed
      FROM payment_allocations a JOIN purchase_invoices i ON i.id = a.invoice_id LEFT JOIN users u ON u.id = a.created_by WHERE a.note_id = ${id} ORDER BY a.created_at`;
    return { n, allocs: allocs.map(toSettlement), bills: Number(n.free) > 0 ? await openBills(tx, n.vendor_id) : [] };
  });
  if (!d) notFound();
  const { n } = d;
  const canRecord = can(ctx.permissions, 'payments.record');
  const t = await getT();
  const kindL = n.kind === 'debit' ? t('purchasing.f.debitNote') : t('purchasing.f.creditNote');
  return (
    <div className="w-full space-y-4">
      {(await searchParams).saved && <PostedToast text={t('purchasing.savedN', { no: n.number })} />}
      <PageHeader back={<BackLink href="/payments?tab=notes">{t('nav:/payments')}</BackLink>} title={n.number} icon="receipt" subtitle={`${n.vendor} · ${fmtDate(n.note_date, t.locale)}`}
        action={<Badge tone={n.kind === 'debit' ? 'blue' : 'green'}>{kindL}</Badge>} />
      <div className="flex flex-wrap gap-2 print:hidden"><DocumentButtons href={printHref('vendor-note', id)} title={`Note ${n.number}`} /></div>
      <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2">
        <Card><p className="text-sm text-muted">{t('common.amount')}</p><p className="font-display text-xl font-extrabold text-brand-800">{inr2(n.amount)}</p></Card>
        <Card><p className="text-sm text-muted">{t('purchasing.notUsedBill')}</p><p className="font-display text-xl font-extrabold text-saffron-700">{inr2(n.free)}</p></Card>
      </div>
      <Card>
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <div><dt className="text-sm text-muted">{t('purchasing.f.vendor')}</dt><dd className="font-semibold"><Link href={`/vendors/${n.vendor_id}/ledger`} className="underline">{n.vendor}</Link></dd></div>
          <div className="sm:col-span-2"><dt className="text-sm text-muted">{t('common.reason')}</dt><dd className="font-semibold [overflow-wrap:anywhere]">{n.reason}</dd></div>
          {n.vendor_note_no && <div><dt className="text-sm text-muted">{t('purchasing.vendorNoteNo')}</dt><dd className="font-semibold">{n.vendor_note_no}</dd></div>}
          {n.receipt_no && <div><dt className="text-sm text-muted">{t('purchasing.grn')}</dt><dd className="font-semibold"><Link href={`/purchases/receipts/${n.receipt_id}`} className="underline">{n.receipt_no}</Link></dd></div>}
          {n.movement_id && <div><dt className="text-sm text-muted">{t('purchasing.goodsReturned')}</dt><dd className="font-semibold"><Link href={`/stock/movements/${n.movement_id}`} className="underline">{t('purchasing.stockEntry')}</Link></dd></div>}
          <div><dt className="text-sm text-muted">{t('purchasing.savedL')}</dt><dd className="font-semibold">{fmtDateTime(n.created_at, t.locale)} · {n.by ?? '—'}</dd></div>
        </dl>
      </Card>
      <section><SectionTitle>{t('purchasing.billsSettled')}</SectionTitle>
        <Settlements rows={d.allocs} back={`/payments/notes/${n.id}`} canUndo={canRecord} empty={t('purchasing.noteNotAgainst')} /></section>
      {canRecord && Number(n.free) > 0 && d.bills.length > 0 && (
        <Card><SectionTitle>{t('purchasing.useAgainst')}</SectionTitle>
          <AllocateForm action={allocateAction} bills={d.bills} available={Number(n.free)} hidden={{ noteId: n.id, back: `/payments/notes/${n.id}` }} /></Card>
      )}
    </div>
  );
}
