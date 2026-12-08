import type { Metadata } from 'next';
import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { createNoteAction } from '@/app/actions/payments';
import { NoteForm, type ReturnRow } from '@/components/purchase-forms';
import { BackLink, PageHeader } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { can } from '@/lib/permissions';
import { openBills, vendorParties } from '@/lib/purchasing';
import { requireTenant } from '@/lib/session';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('purchasing.debitCredit') };
}
const isId = (v?: string) => !!v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

export default async function NewNotePage({ searchParams }: { searchParams: Promise<{ vendor?: string; bill?: string; receipt?: string }> }) {
  const ctx = await requireTenant(undefined, 'payments');
  if (!can(ctx.permissions, 'payments.record') && !can(ctx.permissions, 'purchase.approve')) redirect('/no-access');
  const sp = await searchParams;
  const t = await getT();
  const d = await withTenant(ctx, async (tx) => {
    let vendorId = isId(sp.vendor) ? sp.vendor : undefined;
    let receipt: { id: string; number: string; vendor_id: string } | undefined;
    let returnRows: ReturnRow[] = [];
    if (isId(sp.receipt)) {
      [receipt] = await tx<{ id: string; number: string; vendor_id: string }[]>`SELECT id, number, vendor_id FROM goods_receipts WHERE id = ${sp.receipt!}`;
      if (receipt) {
        vendorId = receipt.vendor_id;
        const rows = await tx<{ product_id: string; unit_id: string; name: string; unit: string; accepted: string; rate: string; gst_rate: string; inclusive: boolean }[]>`
          SELECT gl.product_id, l.unit_id, p.name, un.code AS unit, gl.accepted_qty AS accepted, l.rate, l.gst_rate, po.prices_include_gst AS inclusive
          FROM goods_receipt_lines gl JOIN purchase_order_lines l ON l.id = gl.order_line_id JOIN purchase_orders po ON po.id = l.order_id JOIN products p ON p.id = gl.product_id JOIN units un ON un.id = l.unit_id
          WHERE gl.receipt_id = ${receipt.id} AND gl.accepted_qty > 0`;
        returnRows = rows.map((r) => ({ productId: r.product_id, unitId: r.unit_id, name: r.name, unit: r.unit, accepted: Number(r.accepted), rate: Number(r.rate), gstRate: Number(r.gst_rate), inclusive: r.inclusive }));
      }
    }
    if (isId(sp.bill) && !vendorId) {
      const [b] = await tx`SELECT vendor_id FROM purchase_invoices WHERE id = ${sp.bill!}`;
      vendorId = b?.vendor_id;
    }
    return { vendors: await vendorParties(tx), vendorId, bills: vendorId ? await openBills(tx, vendorId) : [], receipt, returnRows };
  });
  return (
    <div className="w-full">
      <PageHeader back={<BackLink href={d.receipt ? `/purchases/receipts/${d.receipt.id}` : '/payments?tab=notes'}>{d.receipt?.number ?? t('nav:/payments')}</BackLink>} title={t('purchasing.debitCredit')} icon="receipt" subtitle={d.receipt ? t('purchasing.returnAgainst', { no: d.receipt.number }) : t('purchasing.reduceOwe')} />
      <NoteForm action={createNoteAction} idemKey={randomUUID()} vendors={d.vendors} vendorId={d.vendorId} bills={d.bills}
        billId={isId(sp.bill) ? sp.bill : undefined} receiptId={d.receipt?.id} returnRows={d.returnRows} />
    </div>
  );
}
