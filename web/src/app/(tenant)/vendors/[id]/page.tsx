import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { saveVendorAction, uploadDocumentAction } from '@/app/actions/master';
import { ActionForm } from '@/components/action-form';
import { ResponsiveList } from '@/components/list';
import { Alert, Badge, Card, LinkButton, PageHeader, StatTile, fmtDate, inr } from '@/components/ui';
import { Documents } from '@/components/uploads';
import { withTenant } from '@/lib/db';
import { listDocuments } from '@/lib/documents';
import { getT } from '@/lib/i18n/server';
import { statusLabel, statusTone, vendorCategoryLabel } from '@/lib/labels';
import { can } from '@/lib/permissions';
import { PO_STATUS, fiscalYear } from '@/lib/purchasing';
import { requireTenant } from '@/lib/session';
import { maskAccount, vendorSections } from '../fields';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('master.col.vendor') };
}

export default async function VendorPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }>;
}) {
  const ctx = await requireTenant('vendors.view', 'vendors');
  const t = await getT();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const data = await withTenant(ctx, async (tx) => {
    const [v] = await tx`SELECT * FROM vendors WHERE id = ${id}`;
    if (!v) return null;
    const supplies = await tx`
      SELECT vp.id, vp.product_id, vp.price, vp.is_preferred, vp.lead_time_days, vp.status, p.name AS product, p.sku, u.code AS unit,
             (SELECT count(*) FROM vendor_price_history h WHERE h.vendor_product_id = vp.id)::int AS changes, vp.updated_at
      FROM vendor_products vp JOIN products p ON p.id = vp.product_id JOIN units u ON u.id = vp.unit_id
      WHERE vp.vendor_id = ${id} ORDER BY vp.status, p.name`;
    const history = await tx`
      SELECT h.id, h.price, h.changed_at, p.name AS product, u.code AS unit, us.full_name AS changed_by
      FROM vendor_price_history h JOIN vendor_products vp ON vp.id = h.vendor_product_id
      JOIN products p ON p.id = vp.product_id JOIN units u ON u.id = h.unit_id LEFT JOIN users us ON us.id = h.changed_by
      WHERE vp.vendor_id = ${id} ORDER BY h.changed_at DESC LIMIT 15`;
    // Payables: only for people who may see money.
    const money = can(ctx.permissions, 'payments.view') ? (await tx`
      SELECT (SELECT coalesce(sum(amount), 0) FROM vendor_ledger WHERE vendor_id = ${id}) AS balance,
             (SELECT coalesce(sum(i.total), 0) FROM purchase_invoices i WHERE i.vendor_id = ${id} AND i.status <> 'cancelled' AND i.fiscal_year = ${Number(fiscalYear(new Date()).slice(0, 4))}) AS fy_purchases,
             (SELECT coalesce(sum(b.outstanding), 0) FROM purchase_invoices i JOIN purchase_invoice_balances b ON b.invoice_id = i.id
               WHERE i.vendor_id = ${id} AND i.status = 'open' AND i.due_date < current_date) AS overdue`)[0] : null;
    const [q] = await tx`SELECT coalesce(sum(l.received_qty), 0) AS received, coalesce(sum(l.rejected_qty), 0) AS rejected, count(DISTINCT g.id)::int AS receipts
      FROM goods_receipts g JOIN goods_receipt_lines l ON l.receipt_id = g.id WHERE g.vendor_id = ${id}`;
    const orders = await tx`SELECT id, number, status, total, created_at FROM purchase_orders WHERE vendor_id = ${id} ORDER BY created_at DESC LIMIT 5`;
    return { v, supplies, history, money, q, orders, docs: await listDocuments(tx, 'vendor', id) };
  });
  if (!data) notFound();
  const { v } = data;
  const manage = can(ctx.permissions, 'vendors.manage');
  // Full bank details only for people who manage vendors or handle payments.
  const showBank = manage || can(ctx.permissions, 'payments.view');

  return (
    <div className="w-full space-y-4">
      <Link href="/vendors" className="font-semibold text-brand-700 underline">← {t('master.vendors.all')}</Link>
      <PageHeader title={v.name} subtitle={<><span className="font-mono">{v.code}</span>{v.category ? ` · ${vendorCategoryLabel(v.category, t)}` : ''}{v.city ? ` · ${v.city}` : ''}</>}
        action={<Badge tone={statusTone(v.status)}>{statusLabel(v.status, t)}</Badge>} />
      {(await searchParams).saved && <Alert tone="green">{t('master.vd.saved')}</Alert>}
      {v.status === 'blocked' && <Alert>{t('master.vd.blocked')}</Alert>}

      <section aria-label={t('master.vd.summary')} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-line bg-white p-4">
          <p className="text-sm text-muted">{t('master.ledger.opening')}</p>
          <p className="mt-1 text-2xl font-bold [overflow-wrap:anywhere]">{inr(v.opening_balance)}</p>
          <p className="text-sm text-muted">{v.opening_balance_date ? t('master.vd.asOn', { date: fmtDate(v.opening_balance_date, t.locale) }) : t('master.vd.noDate')}</p>
        </div>
        {data.money ? (<>
          <StatTile label={t('master.vd.oweNow')} value={inr(data.money.balance)} href={`/vendors/${v.id}/ledger`} hint={t('master.vd.openLedger')} icon="wallet" tone={Number(data.money.balance) > 0 ? 'saffron' : 'brand'} />
          <StatTile label={t('master.vd.overdue')} value={inr(data.money.overdue)} href={`/payments/new?vendor=${v.id}`} hint={Number(data.money.overdue) > 0 ? t('master.vd.payNow') : t('master.vd.nothingOverdue')} icon="alert" tone={Number(data.money.overdue) > 0 ? 'red' : 'brand'} />
          <StatTile label={t('master.vd.bills', { fy: fiscalYear(new Date()) })} value={inr(data.money.fy_purchases)} icon="receipt" />
        </>) : <div className="col-span-1 lg:col-span-3" />}
        {Number(data.q.received) > 0 && (
          <StatTile label={t('master.vd.quality')} value={`${(100 - (Number(data.q.rejected) / Number(data.q.received)) * 100).toFixed(1)}%`} hint={data.q.receipts === 1 ? t('master.vd.receiptsOne') : t('master.vd.receipts', { count: data.q.receipts })} icon="check" />
        )}
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="min-w-0 text-xl font-semibold">{t('master.vd.recentPo')}</h2>
          {can(ctx.permissions, 'purchase.request') && v.status === 'active' && <LinkButton href={`/purchases/orders/new?vendor=${v.id}`} variant="secondary" icon="plus">{t('master.vd.newOrder')}</LinkButton>}
        </div>
        <ResponsiveList rows={data.orders} href={(r) => `/purchases/orders/${r.id}`} empty={t('master.vd.noPo')}
          columns={[
            { label: t('master.col.order'), primary: true, cell: (r) => <span className="font-mono">{r.number}</span> },
            { label: t('common.date'), cell: (r) => fmtDate(r.created_at, t.locale) },
            { label: t('common.total'), align: 'right', cell: (r) => inr(r.total) },
            { label: t('common.status'), badge: true, cell: (r) => { const [l, tone] = PO_STATUS[r.status] ?? [r.status, 'gray']; return <Badge tone={tone}>{t.dyn(`master.po.${r.status}`, l)}</Badge>; } },
          ]} />
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">{t('master.vd.supplied')}</h2>
        <ResponsiveList rows={data.supplies} href={(r) => `/products/${r.product_id}`}
          empty={t('master.vd.noSupplies')}
          columns={[
            { label: t('master.col.product'), primary: true, cell: (r) => r.product },
            { label: t('master.col.sku'), cell: (r) => <span className="font-mono text-sm">{r.sku}</span> },
            { label: t('master.l.price'), align: 'right', cell: (r) => `${inr(r.price)} / ${r.unit}` },
            { label: t('master.col.delivery'), cell: (r) => r.lead_time_days != null ? t('master.days', { days: r.lead_time_days }) : '—' },
            { label: t('master.col.priceChanges'), align: 'right', cell: (r) => Math.max(0, r.changes - 1) },
            { label: t('common.status'), badge: true, cell: (r) => r.status !== 'active' ? <Badge>{t('master.status.inactive')}</Badge> : r.is_preferred ? <Badge tone="green">{t('master.badge.preferred')}</Badge> : <Badge tone="blue">{t('master.status.active')}</Badge> },
          ]} />
      </section>

      {data.history.length > 0 && (
        <Card>
          <h2 className="mb-2 text-xl font-semibold">{t('master.vd.history')}</h2>
          <ul className="divide-y divide-line">
            {data.history.map((h) => (
              <li key={h.id} className="flex flex-wrap justify-between gap-2 py-2">
                <span className="min-w-0 [overflow-wrap:anywhere]">{h.product}: <strong>{inr(h.price)} / {h.unit}</strong></span>
                <span className="text-sm text-muted">{fmtDate(h.changed_at, t.locale)}{h.changed_by ? ` · ${h.changed_by}` : ''}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {!showBank && <Alert tone="blue">{t('master.vd.bank', { account: maskAccount(v.bank_account_no) })}</Alert>}
      <ActionForm action={saveVendorAction} sections={vendorSections(t, showBank)}
        readOnly={!manage} submitLabel={t('master.saveChanges')} hidden={{ id: v.id }}
        values={{
          name: v.name, businessName: v.business_name, category: v.category, status: v.status, contactPerson: v.contact_person,
          mobile: v.mobile, whatsapp: v.whatsapp, email: v.email, address: v.address, state: v.state, city: v.city, pincode: v.pincode,
          gstin: v.gstin, pan: v.pan, bankName: v.bank_name, bankAccountNo: v.bank_account_no, bankIfsc: v.bank_ifsc, upiId: v.upi_id,
          paymentTermsDays: v.payment_terms_days, creditLimit: v.credit_limit, openingBalance: v.opening_balance,
          openingBalanceDate: v.opening_balance_date ? new Date(v.opening_balance_date).toISOString().slice(0, 10) : '', notes: v.notes,
        }} />

      <Card>
        <h2 className="mb-3 text-xl font-semibold">{t('master.docs.title')}</h2>
        <Documents action={uploadDocumentAction.bind(null, 'vendor', v.id)} docs={data.docs} canUpload={manage}
          labels={['GST certificate', 'PAN card', 'Cancelled cheque', 'FSSAI licence', 'Agreement', 'Other']} />
      </Card>
    </div>
  );
}
