import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ResponsiveList } from '@/components/list';
import { PostedToast } from '@/components/stock-forms';
import { Alert, Badge, BackLink, Card, LinkButton, PageHeader, SectionTitle, fmtDate, fmtDateTime } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { can, PURCHASING } from '@/lib/permissions';
import { requireTenant } from '@/lib/session';
import { getT } from '@/lib/i18n/server';
import { rejectReasonT } from '@/lib/purchasing';
import { fmtQty } from '@/lib/units';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('purchasing.grn') };
}

export default async function ReceiptPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  const ctx = await requireTenant(PURCHASING, 'purchases');
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const d = await withTenant(ctx, async (tx) => {
    const [g] = await tx`SELECT g.*, o.number AS po, v.name AS vendor, w.name AS warehouse, u.full_name AS by FROM goods_receipts g
      JOIN purchase_orders o ON o.id = g.order_id JOIN vendors v ON v.id = g.vendor_id JOIN warehouses w ON w.id = g.warehouse_id LEFT JOIN users u ON u.id = g.created_by WHERE g.id = ${id}`;
    if (!g) return null;
    const lines = await tx`SELECT gl.id, p.id AS product_id, p.name, un.code AS unit, gl.received_qty, gl.accepted_qty, gl.rejected_qty, gl.reject_reason, gl.batch_no, gl.expiry_date
      FROM goods_receipt_lines gl JOIN purchase_order_lines l ON l.id = gl.order_line_id JOIN products p ON p.id = gl.product_id JOIN units un ON un.id = l.unit_id
      WHERE gl.receipt_id = ${id} ORDER BY l.line_no`;
    const notes = await tx`SELECT id, number, amount FROM vendor_notes WHERE receipt_id = ${id} AND status = 'posted'`;
    return { g, lines, notes };
  });
  if (!d) notFound();
  const { g } = d;
  const t = await getT();
  const rejected = d.lines.some((l) => Number(l.rejected_qty) > 0);
  return (
    <div className="w-full space-y-4">
      {(await searchParams).saved && <PostedToast text={t('purchasing.savedStock', { no: g.number })} />}
      <PageHeader back={<BackLink href="/purchases?tab=receipts">{t('nav:/purchases')}</BackLink>} title={g.number} icon="truck" subtitle={`${t('purchasing.tab.receipts')} · ${fmtDate(g.received_on, t.locale)} · ${g.by ?? '—'}`} action={rejected ? <Badge tone="amber">{t('purchasing.someRejected')}</Badge> : <Badge tone="green">{t('purchasing.allAccepted')}</Badge>} />
      {rejected && <Alert tone="amber" title={t('purchasing.rejectedMaterial')}>{t('purchasing.rejectedBody')}</Alert>}
      <Card>
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <div><dt className="text-sm text-muted">{t('purchasing.c.order')}</dt><dd className="font-semibold"><Link href={`/purchases/orders/${g.order_id}`} className="underline">{g.po}</Link></dd></div>
          <div><dt className="text-sm text-muted">{t('purchasing.f.vendor')}</dt><dd className="font-semibold">{g.vendor}</dd></div>
          <div><dt className="text-sm text-muted">{t('purchasing.c.warehouse')}</dt><dd className="font-semibold">{g.warehouse}</dd></div>
          <div><dt className="text-sm text-muted">{t('purchasing.stockEntry')}</dt><dd className="font-semibold">{g.movement_id ? <Link href={`/stock/movements/${g.movement_id}`} className="underline">{t('purchasing.view')}</Link> : '—'}</dd></div>
          {g.challan_no && <div><dt className="text-sm text-muted">{t('purchasing.c.challan')}</dt><dd className="font-semibold">{g.challan_no}</dd></div>}
          {g.vehicle_no && <div><dt className="text-sm text-muted">{t('purchasing.vehicleL')}</dt><dd className="font-semibold">{g.vehicle_no}</dd></div>}
          <div><dt className="text-sm text-muted">{t('purchasing.savedL')}</dt><dd className="font-semibold">{fmtDateTime(g.created_at, t.locale)}</dd></div>
          {g.notes && <div className="sm:col-span-2 lg:col-span-4"><dt className="text-sm text-muted">{t('purchasing.f.note')}</dt><dd className="[overflow-wrap:anywhere]">{g.notes}</dd></div>}
        </dl>
      </Card>
      <section>
        <SectionTitle>{t('purchasing.qualityCheck')}</SectionTitle>
        <ResponsiveList rows={d.lines} href={(l) => `/products/${l.product_id}#stock`} empty={t('purchasing.noItemsDot')}
          mobileRow={(l) => ({ title: l.name, sub: Number(l.rejected_qty) ? `${t('purchasing.rejectedN', { qty: fmtQty(l.rejected_qty) })} · ${rejectReasonT(t, l.reject_reason ?? '')}` : l.batch_no ? `${t('purchasing.batchN', { no: l.batch_no })}${l.expiry_date ? ` · ${t('purchasing.expN', { date: fmtDate(l.expiry_date, t.locale) })}` : ''}` : t('purchasing.allAccepted'),
            value: `${fmtQty(l.accepted_qty)} ${l.unit}`, badge: Number(l.rejected_qty) ? <Badge tone="amber">{t('purchasing.partRejected')}</Badge> : null })}
          columns={[
            { label: t('purchasing.c.item'), primary: true, cell: (l) => l.name },
            { label: t('purchasing.c.received'), align: 'right', cell: (l) => `${fmtQty(l.received_qty)} ${l.unit}` },
            { label: t('purchasing.c.accepted'), align: 'right', cell: (l) => <strong className="text-emerald-700">{fmtQty(l.accepted_qty)}</strong> },
            { label: t('purchasing.f.rejected'), align: 'right', cell: (l) => Number(l.rejected_qty) ? <span className="text-red-700">{fmtQty(l.rejected_qty)}</span> : '—' },
            { label: t('purchasing.f.reason'), cell: (l) => l.reject_reason ? rejectReasonT(t, l.reject_reason) : '—' },
            { label: t('purchasing.batchL'), cell: (l) => l.batch_no ? `${l.batch_no}${l.expiry_date ? ` · ${t('purchasing.expN', { date: fmtDate(l.expiry_date, t.locale) })}` : ''}` : '—' },
          ]} />
      </section>
      {d.notes.length > 0 && <Alert tone="blue">{t('purchasing.f.debitNote')}: {d.notes.map((n, i) => <span key={n.id}>{i > 0 && ', '}<Link href={`/payments/notes/${n.id}`} className="font-semibold underline">{n.number}</Link></span>)}</Alert>}
      <div className="flex flex-wrap gap-2">
        {(can(ctx.permissions, 'payments.record') || can(ctx.permissions, 'purchase.approve')) && <LinkButton href={`/purchases/bills/new?order=${g.order_id}`} variant="accent" icon="receipt">{t('purchasing.enterVendorBill')}</LinkButton>}
        {(can(ctx.permissions, 'payments.record') || can(ctx.permissions, 'purchase.approve')) && <LinkButton href={`/payments/notes/new?receipt=${g.id}`} variant="secondary" icon="stockOut">{t('purchasing.returnDebit')}</LinkButton>}
      </div>
    </div>
  );
}
