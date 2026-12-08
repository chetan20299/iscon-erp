import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { decideRequestAction } from '@/app/actions/purchasing';
import { PostedToast } from '@/components/stock-forms';
import { ResponsiveList } from '@/components/list';
import { DecisionForm } from '@/components/purchase-forms';
import { Alert, Badge, BackLink, Card, LinkButton, PageHeader, SectionTitle, fmtDate, fmtDateTime, inr2 } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { can, PURCHASING } from '@/lib/permissions';
import { PO_STATUS, PR_STATUS, poLabel, prLabel } from '@/lib/purchasing';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';
import { fmtQty } from '@/lib/units';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('purchasing.request') };
}

export default async function RequestPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  const ctx = await requireTenant(PURCHASING, 'purchases');
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const d = await withTenant(ctx, async (tx) => {
    const [r] = await tx`SELECT r.*, w.name AS warehouse, u.full_name AS by, a.full_name AS decided_name
      FROM purchase_requests r JOIN warehouses w ON w.id = r.warehouse_id LEFT JOIN users u ON u.id = r.requested_by LEFT JOIN users a ON a.id = r.decided_by WHERE r.id = ${id}`;
    if (!r) return null;
    const lines = await tx`SELECT l.id, p.id AS product_id, p.name, p.sku, l.qty, un.name AS unit, l.est_rate, v.name AS vendor
      FROM purchase_request_lines l JOIN products p ON p.id = l.product_id JOIN units un ON un.id = l.unit_id LEFT JOIN vendors v ON v.id = l.vendor_id WHERE l.request_id = ${id} ORDER BY p.name`;
    const orders = await tx`SELECT o.id, o.number, o.status, o.total, v.name AS vendor FROM purchase_orders o JOIN vendors v ON v.id = o.vendor_id WHERE o.request_id = ${id} ORDER BY o.created_at`;
    return { r, lines, orders };
  });
  if (!d) notFound();
  const { r } = d;
  const t = await getT();
  const tone = PR_STATUS[r.status][1];
  const label = prLabel(t, r.status);
  const canDecide = r.status === 'submitted' && can(ctx.permissions, 'purchase.approve') && r.requested_by !== ctx.userId;
  const canCancel = ['submitted', 'approved'].includes(r.status) && (r.requested_by === ctx.userId || can(ctx.permissions, 'purchase.approve'));
  const canOrder = ['approved', 'ordered'].includes(r.status) && (can(ctx.permissions, 'purchase.request') || can(ctx.permissions, 'purchase.approve'));
  return (
    <div className="w-full space-y-4">
      {(await searchParams).saved && <PostedToast text={t('purchasing.sentApproval', { no: r.number })} />}
      <PageHeader back={<BackLink href="/purchases?tab=requests">{t('nav:/purchases')}</BackLink>} title={r.number} icon="list" subtitle={`${t('purchasing.request')} · ${fmtDateTime(r.created_at, t.locale)} · ${r.by ?? '—'}`} action={<Badge tone={tone}>{label}</Badge>} />
      {r.status === 'submitted' && r.requested_by === ctx.userId && <Alert tone="blue">{t('purchasing.waitingApprover')}</Alert>}
      {r.decision_note && <Alert tone={r.status === 'rejected' ? 'red' : 'blue'} title={t('purchasing.byName', { label, name: r.decided_name ?? '—' })}>{r.decision_note}</Alert>}
      <Card>
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-3">
          <div><dt className="text-sm text-muted">{t('purchasing.f.neededAt')}</dt><dd className="font-semibold">{r.warehouse}</dd></div>
          <div><dt className="text-sm text-muted">{t('purchasing.f.neededBy')}</dt><dd className="font-semibold">{r.needed_by ? fmtDate(r.needed_by, t.locale) : t('purchasing.notSet')}</dd></div>
          <div><dt className="text-sm text-muted">{t('purchasing.c.items')}</dt><dd className="font-semibold">{d.lines.length}</dd></div>
          {r.notes && <div className="sm:col-span-3"><dt className="text-sm text-muted">{t('purchasing.f.note')}</dt><dd className="[overflow-wrap:anywhere]">{r.notes}</dd></div>}
        </dl>
      </Card>
      <section>
        <SectionTitle>{t('purchasing.c.items')}</SectionTitle>
        <ResponsiveList rows={d.lines} href={(l) => `/products/${l.product_id}`} empty={t('purchasing.noItemsDot')}
          mobileRow={(l) => ({ title: l.name, sub: l.vendor ? t('purchasing.suggestedN', { name: l.vendor }) : l.sku, value: `${fmtQty(l.qty)} ${l.unit}` })}
          columns={[
            { label: t('purchasing.c.item'), primary: true, cell: (l) => l.name },
            { label: t('purchasing.f.quantity'), align: 'right', cell: (l) => `${fmtQty(l.qty)} ${l.unit}` },
            { label: t('purchasing.f.suggestedVendor'), cell: (l) => l.vendor ?? '—' },
          ]} />
      </section>
      {d.orders.length > 0 && (
        <section>
          <SectionTitle>{t('purchasing.orders')}</SectionTitle>
          <Card className="p-0 sm:p-0"><ul className="divide-y divide-line">
            {d.orders.map((o) => (
              <li key={o.id}><Link href={`/purchases/orders/${o.id}`} className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-saffron-50/50">
                <span className="min-w-0"><span className="font-semibold">{o.number}</span> <span className="text-muted">· {o.vendor}</span><span className="block text-sm text-muted">{inr2(o.total)}</span></span>
                <Badge tone={PO_STATUS[o.status][1]}>{poLabel(t, o.status)}</Badge></Link></li>
            ))}
          </ul></Card>
        </section>
      )}
      {canOrder && <LinkButton href={`/purchases/orders/new?request=${r.id}`} variant="accent" icon="cart">{d.orders.length ? t('purchasing.createAnother') : t('purchasing.createOrder')}</LinkButton>}
      {(canDecide || canCancel) && (
        <Card>
          <SectionTitle>{canDecide ? t('purchasing.yourDecision') : t('purchasing.cancelRequest')}</SectionTitle>
          <DecisionForm action={decideRequestAction} hidden={{ id: r.id }} decisions={[
            ...(canDecide ? [{ value: 'approved', label: t('purchasing.approve'), variant: 'primary' as const }, { value: 'rejected', label: t('purchasing.reject'), variant: 'danger' as const, confirm: t('purchasing.rejectRequestQ') }] : []),
            ...(canCancel ? [{ value: 'cancelled', label: t('purchasing.cancelRequest'), variant: 'secondary' as const, confirm: t('purchasing.cancelRequestQ') }] : []),
          ]} />
        </Card>
      )}
    </div>
  );
}
