import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { reverseMovementAction } from '@/app/actions/inventory';
import { ResponsiveList } from '@/components/list';
import { ClearCountDraft, PostedToast, ReverseForm } from '@/components/stock-forms';
import { Alert, Badge, BackLink, Card, PageHeader, SectionTitle, fmtDate, fmtDateTime, inr } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { MANUAL_MOVEMENTS, MOVEMENT_LABELS, TYPE_TONE, inLocations, myLocations } from '@/lib/inventory';
import { can } from '@/lib/permissions';
import { getT } from '@/lib/i18n/server';
import { requireTenant } from '@/lib/session';
import { fmtQty } from '@/lib/units';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('stock.entry.title') };
}

export default async function MovementPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ posted?: string }> }) {
  const ctx = await requireTenant('inventory.view');
  const { id } = await params;
  const t = await getT();
  if (!z.uuid().safeParse(id).success) notFound();
  const data = await withTenant(ctx, async (tx) => {
    const locs = await myLocations(tx, ctx);
    const ids = locs.map((l) => l.id);
    const [m] = await tx`
      SELECT m.*, u.full_name AS by, coalesce(fw.name, fo.name) AS from_name, coalesce(tw.name, tou.name) AS to_name,
             r.id AS reversed_by_id, r.number AS reversed_by, o.number AS reverses_number
      FROM stock_movements m LEFT JOIN users u ON u.id = m.created_by
      LEFT JOIN warehouses fw ON m.from_type = 'warehouse' AND fw.id = m.from_id LEFT JOIN outlets fo ON m.from_type = 'outlet' AND fo.id = m.from_id
      LEFT JOIN warehouses tw ON m.to_type = 'warehouse' AND tw.id = m.to_id LEFT JOIN outlets tou ON m.to_type = 'outlet' AND tou.id = m.to_id
      LEFT JOIN stock_movements r ON r.reverses_movement_id = m.id LEFT JOIN stock_movements o ON o.id = m.reverses_movement_id
      WHERE m.id = ${id} AND (m.from_id = ANY(${ids}::uuid[]) OR m.to_id = ANY(${ids}::uuid[]))`;
    if (!m) return null;
    const lines = await tx`
      SELECT l.id, l.product_id, p.name, u.code AS unit, l.qty, l.unit_cost, l.value, l.balance_after, l.entered_qty, eu.code AS entered_unit,
             coalesce(w.name, o.name) AS location, sb.batch_no, sb.expiry_date
      FROM stock_ledger l JOIN products p ON p.id = l.product_id JOIN units u ON u.id = p.stock_unit_id
      LEFT JOIN units eu ON eu.id = l.entered_unit_id LEFT JOIN warehouses w ON w.id = l.warehouse_id LEFT JOIN outlets o ON o.id = l.outlet_id
      LEFT JOIN stock_batches sb ON sb.id = l.batch_id
      WHERE l.movement_id = ${id} AND ${inLocations(tx, locs, 'l')} ORDER BY l.id`; // only my side: a dispatch's warehouse cost is head-office data
    const counts = m.movement_type === 'count' ? await tx`
      SELECT c.product_id AS id, p.name, u.code AS unit, c.expected_qty, c.counted_qty, c.counted_qty - c.expected_qty AS diff, (c.counted_qty - c.expected_qty) * c.unit_cost AS value
      FROM stock_count_lines c JOIN products p ON p.id = c.product_id JOIN units u ON u.id = p.stock_unit_id
      WHERE c.movement_id = ${id} ORDER BY abs((c.counted_qty - c.expected_qty) * c.unit_cost) DESC, p.name` : [];
    return { m, lines, counts };
  });
  if (!data) notFound();
  const { m, lines, counts } = data;
  const sum = (sign: number) => lines.filter((l) => Math.sign(Number(l.qty)) === sign).reduce((s, l) => s + Math.abs(Number(l.value)), 0);
  // A transfer's two sides carry the same value; the user may see only one of them.
  const value = m.movement_type === 'transfer' ? Math.max(sum(1), sum(-1)) : sum(1) + sum(-1);
  const canReverse = can(ctx.permissions, 'inventory.adjust') && MANUAL_MOVEMENTS.includes(m.movement_type) && !m.reversed_by;
  const posted = (await searchParams).posted;
  const shortVal = counts.reduce((s, c) => s + Math.min(0, Number(c.value)), 0);
  const extraVal = counts.reduce((s, c) => s + Math.max(0, Number(c.value)), 0);
  const typeLabel = t.dyn(`movement.${m.movement_type}`, MOVEMENT_LABELS[m.movement_type] ?? m.movement_type);
  const [rbA, rbB] = t('stock.entry.reversedBy').split('{link}');
  const [rvA, rvB] = t('stock.entry.reverses').split('{link}');

  return (
    <div className="w-full space-y-4">
      {posted && <PostedToast text={t('stock.entry.savedToast', { number: m.number })} />}
      {posted && m.movement_type === 'count' && <ClearCountDraft />}
      <PageHeader back={<BackLink href="/stock/movements">{t('stock.history.title')}</BackLink>} title={m.number} icon="ledger" subtitle={`${typeLabel} · ${fmtDateTime(m.created_at, t.locale)} · ${m.by ?? t('common.system')}`}
        action={m.reversed_by ? <Badge tone="gray">{t('stock.reversed')}</Badge> : <Badge tone={TYPE_TONE[m.movement_type]}>{typeLabel}</Badge>} />
      {posted && <Alert tone="green" title={t('stock.entry.saved')}>{t('stock.entry.updated')}</Alert>}
      {m.reversed_by && <Alert tone="amber">{rbA}<Link className="font-semibold underline" href={`/stock/movements/${m.reversed_by_id}`}>{m.reversed_by}</Link>{rbB}</Alert>}
      {m.reverses_movement_id && <Alert tone="blue">{rvA}<Link className="font-semibold underline" href={`/stock/movements/${m.reverses_movement_id}`}>{m.reverses_number}</Link>{rvB}</Alert>}

      <Card>
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <div><dt className="text-sm text-muted">{m.movement_type === 'transfer' ? t('stock.entry.fromTo') : t('stock.col.location')}</dt><dd className="font-semibold">{m.movement_type === 'transfer' ? `${m.from_name} → ${m.to_name}` : m.to_name ?? m.from_name}</dd></div>
          <div><dt className="text-sm text-muted">{t('stock.col.value')}</dt><dd className="font-semibold">{inr(value)}</dd></div>
          {m.reason && <div><dt className="text-sm text-muted">{t('stock.col.reason')}</dt><dd className="font-semibold">{t.dyn(`stock.reason.${m.reason}`, m.reason)}</dd></div>}
          {m.reference && <div><dt className="text-sm text-muted">{t('stock.entry.reference')}</dt><dd className="font-semibold">{m.reference}</dd></div>}
          {m.notes && <div className="sm:col-span-2 lg:col-span-4"><dt className="text-sm text-muted">{t('stock.entry.note')}</dt><dd className="[overflow-wrap:anywhere]">{m.notes}</dd></div>}
        </dl>
      </Card>

      {m.movement_type === 'count' && (
        <section>
          <SectionTitle>{t('stock.entry.countResult')}</SectionTitle>
          <div className="mb-3 grid grid-cols-3 gap-2 sm:gap-3">
            <Card><p className="text-sm text-muted">{t('stock.entry.itemsCounted')}</p><p className="font-display text-2xl font-extrabold text-brand-800">{counts.length}</p></Card>
            <Card><p className="text-sm text-muted">{t('stock.entry.shortValue')}</p><p className="font-display text-2xl font-extrabold text-red-700">{inr(Math.abs(shortVal))}</p></Card>
            <Card><p className="text-sm text-muted">{t('stock.entry.extraValue')}</p><p className="font-display text-2xl font-extrabold text-emerald-700">{inr(extraVal)}</p></Card>
          </div>
          <ResponsiveList rows={counts} href={(r) => `/products/${r.id}#stock`} empty={t('stock.entry.noItems')}
            columns={[
              { label: t('stock.col.item'), primary: true, cell: (r) => r.name },
              { label: t('stock.col.expected'), align: 'right', cell: (r) => `${fmtQty(r.expected_qty)} ${r.unit}` },
              { label: t('stock.col.counted'), align: 'right', cell: (r) => `${fmtQty(r.counted_qty)} ${r.unit}` },
              { label: t('stock.col.value'), align: 'right', cell: (r) => inr(r.value) },
              { label: t('stock.col.difference'), badge: true, cell: (r) => Number(r.diff) === 0 ? <Badge tone="green">{t('stock.entry.matches')}</Badge>
                  : <Badge tone={Number(r.diff) < 0 ? 'red' : 'blue'}>{Number(r.diff) > 0 ? '+' : ''}{fmtQty(r.diff)} {r.unit}</Badge> },
            ]} />
        </section>
      )}

      <section>
        <SectionTitle>{m.movement_type === 'count' ? t('stock.entry.changesPosted') : t('stock.col.items')}</SectionTitle>
        <ResponsiveList rows={lines} href={(r) => `/products/${r.product_id}#stock`} emptyIcon="check" empty={t('stock.entry.noChange')}
          columns={[
            { label: t('stock.col.item'), primary: true, cell: (r) => r.name },
            { label: t('stock.col.location'), cell: (r) => r.location },
            { label: t('stock.col.entered'), hideOnMobile: true, cell: (r) => r.entered_qty ? `${fmtQty(r.entered_qty)} ${r.entered_unit}` : '—' },
            { label: t('stock.col.batch'), cell: (r) => r.batch_no ? <span>{r.batch_no}{r.expiry_date && <span className="text-muted"> · {t('stock.entry.exp', { date: fmtDate(r.expiry_date, t.locale) })}</span>}</span> : '—' },
            { label: t('stock.col.cost'), align: 'right', hideOnMobile: true, cell: (r) => `₹${Number(r.unit_cost).toFixed(2)}/${r.unit}` },
            { label: t('stock.col.value'), align: 'right', cell: (r) => inr(r.value) },
            { label: t('stock.col.balanceAfter'), align: 'right', cell: (r) => `${fmtQty(r.balance_after)} ${r.unit}` },
            { label: t('stock.col.change'), badge: true, cell: (r) => <Badge tone={Number(r.qty) > 0 ? 'green' : 'red'}>{Number(r.qty) > 0 ? '+' : ''}{fmtQty(r.qty)} {r.unit}</Badge> },
          ]} />
      </section>

      {canReverse && (
        <Card>
          <SectionTitle>{t('stock.entry.mistake')}</SectionTitle>
          <p className="mb-3 text-muted">{t('stock.entry.mistakeBody')}</p>
          <ReverseForm action={reverseMovementAction} movementId={m.id} idemKey={randomUUID()} number={m.number} />
        </Card>
      )}
    </div>
  );
}
