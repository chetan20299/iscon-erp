import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { Settlements, toSettlement } from '@/components/settlements';
import { DocumentButtons } from '@/components/preview';
import { Badge, BackLink, Card, LinkButton, PageHeader, SectionTitle, fmtDate, inr2 } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { printHref } from '@/lib/print-docs';
import { can } from '@/lib/permissions';
import { billStateT } from '@/lib/franchise';
import { getT } from '@/lib/i18n/server';
import { outletScope } from '@/lib/scope';
import { requireTenant } from '@/lib/session';
import { fmtQty } from '@/lib/units';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('dues.inv.title') };
}

export default async function FranchiseInvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireTenant(undefined, 'franchise_ordering');
  const perms = ctx.permissions;
  const t = await getT();
  const L = t.locale;
  if (!can(perms, 'payments.view') && !can(perms, 'orders.place')) redirect('/no-access');
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const d = await withTenant(ctx, async (tx) => {
    const [i] = await tx`
      SELECT i.*, b.settled, b.outstanding, o.name AS outlet, o.code AS outlet_code, o.gstin AS outlet_gstin, o.address AS outlet_address, o.state AS outlet_state,
             f.number AS order_no, w.name AS warehouse, w.gstin AS w_gstin, w.address AS w_address, w.state AS w_state,
             t.name AS business, t.legal_name, t.gstin AS t_gstin
      FROM franchise_invoices i JOIN franchise_invoice_balances b ON b.invoice_id = i.id JOIN outlets o ON o.id = i.outlet_id
      JOIN franchise_orders f ON f.id = i.order_id JOIN warehouses w ON w.id = f.warehouse_id JOIN tenants t ON t.id = i.tenant_id
      WHERE i.id = ${id} AND ${outletScope(tx, ctx)}`;
    if (!i) return null;
    const lines = await tx`SELECT l.*, u.code AS unit, p.hsn_code FROM franchise_invoice_lines l JOIN units u ON u.id = l.unit_id JOIN products p ON p.id = l.product_id
                           WHERE l.invoice_id = ${id} ORDER BY l.description`;
    const allocs = await tx`SELECT a.*, u.full_name AS by, p.number AS doc_no, p.id AS doc_id, '/dues/payments/' || p.id AS doc_href,
        EXISTS (SELECT 1 FROM franchise_allocations r WHERE r.reverses_id = a.id) AS reversed
      FROM franchise_allocations a JOIN franchise_payments p ON p.id = a.payment_id LEFT JOIN users u ON u.id = a.created_by
      WHERE a.invoice_id = ${id} ORDER BY a.created_at`;
    return { i, lines, allocs: allocs.map(toSettlement) };
  });
  if (!d) notFound();
  const { i } = d;
  const [label, tone] = billStateT(t, i.status, Number(i.total), Number(i.outstanding), i.due_date);
  const open = i.status === 'open' && Number(i.outstanding) > 0;
  return (
    <div className="w-full space-y-4">
      <PageHeader back={<BackLink href={`/dues?tab=invoices&outlet=${i.outlet_id}`}>{t('dues.back')}</BackLink>} title={i.number} icon="receipt" subtitle={t('dues.inv.sub', { outlet: i.outlet, date: fmtDate(i.invoice_date, L), due: fmtDate(i.due_date, L) })} action={<Badge tone={tone}>{label}</Badge>} />
      <div className="flex flex-wrap gap-2 print:hidden"><DocumentButtons href={printHref('franchise-invoice', id)} title={t('dues.inv.docTitle', { number: i.number })} /></div>
      <Card>
        <p className="mb-3 text-center font-display text-lg font-extrabold tracking-wide text-brand-800">{t('dues.inv.taxInvoice')}</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div><p className="text-sm text-muted">{t('dues.inv.from')}</p><p className="font-semibold">{i.legal_name || i.business}</p>
            <p className="text-sm [overflow-wrap:anywhere]">{i.warehouse}{i.w_address ? `, ${i.w_address}` : ''}{i.w_state ? `, ${i.w_state}` : ''}</p>
            {(i.w_gstin || i.t_gstin) && <p className="text-sm">GSTIN {i.w_gstin || i.t_gstin}</p>}</div>
          <div><p className="text-sm text-muted">{t('dues.inv.billTo')}</p><p className="font-semibold">{i.outlet} ({i.outlet_code})</p>
            {i.outlet_address && <p className="text-sm [overflow-wrap:anywhere]">{i.outlet_address}{i.outlet_state ? `, ${i.outlet_state}` : ''}</p>}
            {i.outlet_gstin && <p className="text-sm">GSTIN {i.outlet_gstin}</p>}</div>
        </div>
        <p className="mt-3 text-sm text-muted">{t('dues.inv.order')} <Link href={`/orders/${i.order_id}`} className="underline print:no-underline">{i.order_no}</Link> · {i.tax_type === 'inter' ? t('dues.inv.igst') : 'CGST + SGST'}</p>
      </Card>
      <Card className="scroll-x p-0 sm:p-0">
        <table className="w-full min-w-max text-sm">
          <thead className="bg-brand-50/60 text-left text-brand-800">
            <tr className="whitespace-nowrap"><th className="px-4 py-2.5">{t('dues.inv.item')}</th><th className="px-3 py-2.5">{t('dues.inv.hsn')}</th><th className="px-3 py-2.5 text-right">{t('dues.inv.qty')}</th>
              <th className="px-3 py-2.5 text-right">{t('dues.inv.rate')}</th><th className="px-3 py-2.5 text-right">{t('dues.inv.taxable')}</th><th className="px-3 py-2.5 text-right">{t('dues.inv.gst')}</th><th className="px-4 py-2.5 text-right">{t('dues.inv.amount')}</th></tr>
          </thead>
          <tbody className="divide-y divide-line">
            {d.lines.map((l) => (
              <tr key={l.id} className="whitespace-nowrap">
                <td className="px-4 py-2.5 font-semibold">{l.description}</td><td className="px-3 py-2.5">{l.hsn_code ?? '—'}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{fmtQty(Number(l.qty))} {l.unit}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{inr2(l.rate)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{inr2(l.taxable)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{inr2(l.tax)} <span className="text-muted">({Number(l.gst_rate)}%)</span></td>
                <td className="px-4 py-2.5 text-right font-semibold tabular-nums">{inr2(Number(l.taxable) + Number(l.tax))}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="ml-auto max-w-xs space-y-1 px-4 py-3 text-sm">
          <div className="flex justify-between"><dt>{t('dues.inv.taxable')}</dt><dd className="tabular-nums">{inr2(i.subtotal)}</dd></div>
          {i.tax_type === 'inter' ? <div className="flex justify-between"><dt>IGST</dt><dd className="tabular-nums">{inr2(i.igst)}</dd></div>
            : <><div className="flex justify-between"><dt>CGST</dt><dd className="tabular-nums">{inr2(i.cgst)}</dd></div><div className="flex justify-between"><dt>SGST</dt><dd className="tabular-nums">{inr2(i.sgst)}</dd></div></>}
          <div className="flex justify-between border-t border-line pt-1 font-display text-base font-extrabold text-brand-800"><dt>{t('dues.inv.total')}</dt><dd className="tabular-nums">{inr2(i.total)}</dd></div>
          <div className="flex justify-between text-emerald-700"><dt>{t('dues.inv.paid')}</dt><dd className="tabular-nums">{inr2(i.settled)}</dd></div>
          <div className="flex justify-between font-semibold"><dt>{t('dues.inv.toPay')}</dt><dd className="tabular-nums">{inr2(i.outstanding)}</dd></div>
        </dl>
      </Card>
      <section className="print:hidden">
        <SectionTitle>{t('dues.inv.payments')}</SectionTitle>
        <Settlements rows={d.allocs} back={`/dues/invoices/${i.id}`} canUndo={false} empty={t('dues.inv.nothingPaid')} />
      </section>
      <div className="flex flex-wrap gap-2 print:hidden">
        {open && (can(perms, 'payments.record') || can(perms, 'orders.place')) && <LinkButton href={`/dues/payments/new?outlet=${i.outlet_id}`} variant="accent" icon="wallet">{can(perms, 'payments.record') ? t('dues.recordPayment') : t('dues.reportPayment')}</LinkButton>}
      </div>
    </div>
  );
}
