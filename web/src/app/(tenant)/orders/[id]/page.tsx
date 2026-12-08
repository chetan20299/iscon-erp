import type { Metadata } from 'next';
import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { cancelOrderAction, decideOrderAction, dispatchOrderAction, receiveOrderAction } from '@/app/actions/franchise';
import { StepForm, type StepRow } from '@/components/franchise-forms';
import { DecisionForm } from '@/components/purchase-forms';
import { PostedToast } from '@/components/stock-forms';
import { DocumentButtons } from '@/components/preview';
import { Alert, BackLink, Badge, Card, PageHeader, SectionTitle, cx, fmtDate, fmtDateTime, inr2 } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { printHref } from '@/lib/print-docs';
import { creditProblem, orderStatus, outletDues } from '@/lib/franchise';
import { getT } from '@/lib/i18n/server';
import { myLocations } from '@/lib/inventory';
import { can } from '@/lib/permissions';
import { outletScope } from '@/lib/scope';
import { requireTenant } from '@/lib/session';
import { fmtQty } from '@/lib/units';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('orders.detail.title') };
}

export default async function OrderPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string; received?: string }> }) {
  // orders.receive too: receiving is done on this page. Cart operators have none of these, so no rates (audit L8).
  const ctx = await requireTenant(['orders.place', 'orders.approve', 'orders.dispatch', 'orders.receive'], 'franchise_ordering');
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const p = ctx.permissions;
  const t = await getT();
  const L = t.locale;
  const d = await withTenant(ctx, async (tx) => {
    const locs = await myLocations(tx, ctx);
    const [o] = await tx`
      SELECT f.*, o.name AS outlet, o.phone AS outlet_phone, w.name AS warehouse, cu.full_name AS placed_by, du.full_name AS decided_name,
             su.full_name AS sent_by, ru.full_name AS received_name
      FROM franchise_orders f JOIN outlets o ON o.id = f.outlet_id JOIN warehouses w ON w.id = f.warehouse_id
      LEFT JOIN users cu ON cu.id = f.created_by LEFT JOIN users du ON du.id = f.decided_by
      LEFT JOIN users su ON su.id = f.dispatched_by LEFT JOIN users ru ON ru.id = f.received_by
      WHERE f.id = ${id} AND (${outletScope(tx, ctx)} OR f.warehouse_id = ANY(${locs.filter((l) => l.type === 'warehouse').map((l) => l.id)}::uuid[]))`;
    if (!o) return null;
    const lines = await tx`
      SELECT l.*, pr.name, pr.sku, u.name AS unit, u.code AS unit_code FROM franchise_order_lines l
      JOIN products pr ON pr.id = l.product_id JOIN units u ON u.id = l.unit_id WHERE l.order_id = ${id} ORDER BY l.line_no`;
    const [inv] = await tx`SELECT i.id, i.number, i.total, b.outstanding FROM franchise_invoices i JOIN franchise_invoice_balances b ON b.invoice_id = i.id
                           WHERE i.order_id = ${id} AND i.status <> 'cancelled'`;
    const dues = o.status === 'submitted' ? await outletDues(tx, o.outlet_id) : null;
    const atOutlet = locs.some((l) => l.type === 'outlet' && l.id === o.outlet_id);
    const atWarehouse = locs.some((l) => l.type === 'warehouse' && l.id === o.warehouse_id);
    return { o, lines, inv, dues, atOutlet, atWarehouse };
  });
  if (!d) notFound();
  const { o, lines } = d;
  const sp = await searchParams;
  const [label, tone] = orderStatus(t, o.status);
  const canApprove = o.status === 'submitted' && can(p, 'orders.approve') && o.created_by !== ctx.userId;
  const canPack = o.status === 'approved' && can(p, 'orders.dispatch') && d.atWarehouse;
  const canReceive = o.status === 'dispatched' && ((can(p, 'orders.receive') && d.atOutlet) || can(p, 'orders.approve'));
  const canCancel = ['submitted', 'approved'].includes(o.status) && (o.created_by === ctx.userId || can(p, 'orders.approve'));
  const n = (v: unknown) => (v == null ? null : Number(v));
  const estimate = lines.reduce((s, l) => s + Number(l.approved_qty ?? l.qty) * Number(l.rate) * (o.prices_include_gst ? 1 : 1 + Number(l.gst_rate) / 100), 0);
  const credit = d.dues ? creditProblem(d.dues, estimate, t) : null;
  const short = lines.filter((l) => n(l.received_qty) != null && (Number(l.received_qty) < Number(l.dispatched_qty) || Number(l.damaged_qty) > 0));

  const rows = (pick: (l: (typeof lines)[number]) => number, hint: (l: (typeof lines)[number]) => string): StepRow[] =>
    lines.map((l) => ({ lineId: l.id, name: l.name, unit: l.unit, max: pick(l), hint: hint(l) })).filter((r) => r.max > 0);
  const waText = encodeURIComponent(t('orders.waText', { number: o.number, outlet: o.outlet, items: lines.map((l) => `${l.name} ${fmtQty(Number(l.dispatched_qty ?? l.approved_qty ?? l.qty))} ${l.unit_code}`).join(', '), status: label }));
  const phone = String(o.outlet_phone ?? '').replace(/\D/g, '').slice(-10);

  return (
    <div className="w-full space-y-4">
      {sp.saved && <PostedToast text={o.status === 'approved' ? t('orders.savedAuto', { number: o.number }) : t('orders.savedSent', { number: o.number })} />}
      {sp.received && <PostedToast text={d.inv ? t('orders.receivedInv', { number: d.inv.number }) : t('orders.receivedOk')} />}
      <PageHeader back={<BackLink href="/orders">{t('orders.title')}</BackLink>} title={o.number} icon="cart" subtitle={t('orders.detail.sub', { outlet: o.outlet, warehouse: o.warehouse, date: fmtDate(o.created_at, L) })} action={<Badge tone={tone}>{label}</Badge>} />
      <div className="flex flex-wrap gap-2 print:hidden"><DocumentButtons href={printHref('outlet-order', id)} title={t('orders.docTitle', { number: o.number })} /></div>

      {/* Where it is now */}
      <ol className="scroll-x -mx-4 flex gap-2 px-4" aria-label={t('orders.progress')}>
        {[['submitted', t('orders.step.placed')], ['approved', t('orders.step.approved')], ['dispatched', t('orders.step.sent')], ['received', t('orders.step.received')]].map(([s, step], i) => {
          const order = ['submitted', 'approved', 'dispatched', 'received'];
          const reached = order.indexOf(o.status) >= i;
          const stopped = ['rejected', 'cancelled'].includes(o.status);
          return (
            <li key={s} className={cx('flex min-w-28 flex-1 items-center gap-2 rounded-2xl border px-3 py-2 text-sm font-semibold',
              stopped ? 'border-line bg-white text-stone-400' : reached ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-line bg-white text-muted')}>
              <span className={cx('flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs', reached && !stopped ? 'bg-emerald-600 text-white' : 'bg-stone-200')}>{i + 1}</span>{step}
            </li>
          );
        })}
      </ol>

      {o.status === 'rejected' && <Alert title={t('orders.notApproved')}>{o.decision_note}</Alert>}
      {o.status === 'cancelled' && <Alert tone="amber" title={t('orders.cancelled')}>{o.decision_note}</Alert>}
      {short.length > 0 && (
        <Alert tone="amber" title={t('orders.shortTitle')}>
          {short.map((l) => `${t('orders.shortLine', { name: l.name, sent: fmtQty(Number(l.dispatched_qty)), arrived: fmtQty(Number(l.received_qty)) })}${Number(l.damaged_qty) ? `, ${t('orders.shortDamaged', { qty: fmtQty(Number(l.damaged_qty)) })}` : ''} (${l.receipt_remark})`).join(' · ')}.
          {' '}{t('orders.onlyGood')}
        </Alert>
      )}
      {d.inv && (
        <Card className="flex flex-wrap items-center justify-between gap-3">
          <div><p className="text-sm text-muted">{t('orders.invoice')}</p><p className="font-display text-xl font-extrabold text-brand-800">{d.inv.number} · {inr2(d.inv.total)}</p>
            <p className="text-sm text-muted">{Number(d.inv.outstanding) > 0 ? t('orders.toPay', { amount: inr2(d.inv.outstanding) }) : t('orders.paid')}</p></div>
          <Link href={`/dues/invoices/${d.inv.id}`} className="inline-flex min-h-12 items-center rounded-full bg-brand-700 px-5 font-semibold text-white active:scale-95">{t('orders.openInvoice')}</Link>
        </Card>
      )}

      <section>
        <SectionTitle>{t('orders.itemsTitle')}</SectionTitle>
        <Card className="scroll-x p-0 sm:p-0">
          <table className="w-full min-w-max text-sm">
            <thead className="bg-brand-50/60 text-left text-brand-800">
              <tr className="whitespace-nowrap">
                <th className="px-4 py-2.5">{t('orders.th.item')}</th><th className="px-3 py-2.5 text-right">{t('orders.th.ordered')}</th><th className="px-3 py-2.5 text-right">{t('orders.th.approved')}</th>
                <th className="px-3 py-2.5 text-right">{t('orders.th.sent')}</th><th className="px-3 py-2.5 text-right">{t('orders.th.arrived')}</th><th className="px-3 py-2.5 text-right">{t('orders.th.rate')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {lines.map((l) => (
                <tr key={l.id} className="whitespace-nowrap">
                  <td className="px-4 py-2.5"><span className="font-semibold">{l.name}</span> <span className="text-muted">{l.sku}</span></td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{fmtQty(Number(l.qty))} {l.unit_code}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{n(l.approved_qty) == null ? '—' : fmtQty(Number(l.approved_qty))}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{n(l.dispatched_qty) == null ? '—' : fmtQty(Number(l.dispatched_qty))}</td>
                  <td className={cx('px-3 py-2.5 text-right tabular-nums', short.includes(l) && 'font-semibold text-red-700')}>
                    {n(l.received_qty) == null ? '—' : `${fmtQty(Number(l.received_qty) - Number(l.damaged_qty))}${Number(l.damaged_qty) ? ` + ${t('orders.shortDamaged', { qty: fmtQty(Number(l.damaged_qty)) })}` : ''}`}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{inr2(l.rate)} <span className="text-muted">{o.prices_include_gst ? `${t('orders.incl')} ` : '+'}{Number(l.gst_rate)}%</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <p className="mt-2 text-right text-sm text-muted">{t('orders.estimateAsOrdered')} <strong className="text-brand-800">{inr2(o.total)}</strong></p>
      </section>

      {canApprove && (
        <Card><SectionTitle>{t('orders.approveTitle')}</SectionTitle>
          <p className="-mt-2 mb-3 text-sm text-muted">{d.dues!.creditLimit != null ? t('orders.approveHintLimit', { dues: inr2(d.dues!.outstanding), limit: inr2(d.dues!.creditLimit) }) : t('orders.approveHint', { dues: inr2(d.dues!.outstanding) })}</p>
          <StepForm action={decideOrderAction} mode="approve" hidden={{ id: o.id }} creditWarning={credit}
            rows={lines.map((l) => ({ lineId: l.id, name: l.name, unit: l.unit, max: Number(l.qty), hint: t('orders.hintOrdered', { qty: fmtQty(Number(l.qty)), unit: l.unit_code }) }))} />
        </Card>
      )}
      {o.status === 'submitted' && !canApprove && <Alert tone="blue">{t('orders.waitHo')}</Alert>}
      {canPack && (
        <Card><SectionTitle>{t('orders.packTitle', { warehouse: o.warehouse })}</SectionTitle>
          <p className="-mt-2 mb-3 text-sm text-muted">{t('orders.packHint')}</p>
          <StepForm action={dispatchOrderAction} mode="dispatch" hidden={{ id: o.id }} idemKey={randomUUID()}
            rows={rows((l) => Number(l.approved_qty ?? 0), (l) => t('orders.hintApproved', { qty: fmtQty(Number(l.approved_qty)), unit: l.unit_code }))} />
        </Card>
      )}
      {o.status === 'approved' && !canPack && <Alert tone="blue">{t('orders.approvedWait', { warehouse: o.warehouse })}</Alert>}
      {canReceive && (
        <Card><SectionTitle>{d.atOutlet ? t('orders.checkArrived') : t('orders.confirmForOutlet')}</SectionTitle>
          <p className="-mt-2 mb-3 text-sm text-muted">{t('orders.receiveHint')}</p>
          <StepForm action={receiveOrderAction} mode="receive" hidden={{ id: o.id }} idemKey={randomUUID()}
            rows={rows((l) => Number(l.dispatched_qty ?? 0), (l) => t('orders.hintSent', { qty: fmtQty(Number(l.dispatched_qty)), unit: l.unit_code }))} />
        </Card>
      )}
      {o.status === 'dispatched' && !canReceive && <Alert tone="blue">{o.vehicle_no ? t('orders.onWayToVehicle', { outlet: o.outlet, vehicle: o.vehicle_no }) : t('orders.onWayTo', { outlet: o.outlet })}</Alert>}

      <Card>
        <SectionTitle>{t('orders.history')}</SectionTitle>
        <ul className="space-y-2 text-sm">
          <li><strong>{t('orders.step.placed')}</strong> {fmtDateTime(o.created_at, L)} · {o.placed_by ?? '—'}{o.needed_by ? ` · ${t('orders.neededByDate', { date: fmtDate(o.needed_by, L) })}` : ''}{o.notes ? ` · “${o.notes}”` : ''}</li>
          {o.decided_at && <li><strong>{o.status === 'rejected' ? t('orders.status.rejected') : o.status === 'cancelled' ? t('orders.cancelled') : t('orders.step.approved')}</strong> {fmtDateTime(o.decided_at, L)} · {o.decided_name ?? t('orders.automatically')}{o.decision_note ? ` · ${o.decision_note}` : ''}</li>}
          {o.dispatched_at && <li><strong>{t('orders.step.sent')}</strong> {fmtDateTime(o.dispatched_at, L)} · {o.sent_by}{o.vehicle_no ? ` · ${o.vehicle_no}` : ''}{o.dispatch_movement_id && <> · <Link className="underline" href={`/stock/movements/${o.dispatch_movement_id}`}>{t('orders.stockEntry')}</Link></>}</li>}
          {o.received_at && <li><strong>{t('orders.step.received')}</strong> {fmtDateTime(o.received_at, L)} · {o.received_name}{o.receipt_note ? ` · ${o.receipt_note}` : ''}{o.receipt_movement_id && <> · <Link className="underline" href={`/stock/movements/${o.receipt_movement_id}`}>{t('orders.stockEntry')}</Link></>}</li>}
        </ul>
      </Card>

      <div className="flex flex-wrap gap-2 print:hidden">
        {phone.length === 10 && <a href={`https://wa.me/91${phone}?text=${waText}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-12 items-center justify-center gap-2 rounded-full border border-emerald-300 bg-emerald-50 px-5 font-semibold text-emerald-800 active:scale-[0.97]">{t('orders.whatsapp')}</a>}
      </div>
      {canCancel && (
        <Card><SectionTitle>{t('orders.cancelTitle')}</SectionTitle>
          <DecisionForm action={cancelOrderAction} hidden={{ id: o.id }} notePlaceholder={t('orders.cancelWhy')}
            decisions={[{ value: 'cancel', label: t('orders.cancelTitle'), variant: 'danger', confirm: t('orders.cancelConfirm') }]} />
        </Card>
      )}
    </div>
  );
}
