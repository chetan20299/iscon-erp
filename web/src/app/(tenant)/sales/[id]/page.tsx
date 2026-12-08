import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { reverseSalesAction } from '@/app/actions/sales';
import { DecisionForm } from '@/components/purchase-forms';
import { PostedToast } from '@/components/stock-forms';
import { DocumentButtons } from '@/components/preview';
import { Alert, Badge, BackLink, Card, PageHeader, SectionTitle, fmtDate, fmtDateTime, inr2 } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n/server';
import { printHref } from '@/lib/print-docs';
import { can } from '@/lib/permissions';
import { salesSource } from '@/lib/sales';
import { outletScope } from '@/lib/scope';
import { requireTenant } from '@/lib/session';
import { fmtQty } from '@/lib/units';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('sales.entryTitle') };
}

export default async function SalesEntryPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  const ctx = await requireTenant();
  const t = await getT();
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  if (!can(ctx.permissions, 'sales.record') && !can(ctx.permissions, 'sales.import')) notFound();
  const sp = await searchParams;
  const d = await withTenant(ctx, async (tx) => {
    const [e] = await tx`SELECT e.*, o.name AS outlet, u.full_name AS by, su.full_name AS status_name FROM sales_entries e JOIN outlets o ON o.id = e.outlet_id
      LEFT JOIN users u ON u.id = e.created_by LEFT JOIN users su ON su.id = e.status_by WHERE e.id = ${id} AND ${outletScope(tx, ctx)}`;
    if (!e) return null;
    const lines = await tx`SELECT l.*, p.name, u.code AS unit, r.version FROM sales_lines l JOIN products p ON p.id = l.product_id
      JOIN units u ON u.id = p.stock_unit_id LEFT JOIN recipes r ON r.id = l.recipe_id WHERE l.entry_id = ${id} ORDER BY p.name`;
    const used = await tx`SELECT c.qty, c.unit_cost, p.name, u.code AS unit FROM sales_consumption c JOIN products p ON p.id = c.product_id
      JOIN units u ON u.id = p.stock_unit_id WHERE c.entry_id = ${id} ORDER BY p.name`;
    return { e, lines, used };
  });
  if (!d) notFound();
  const { e } = d;
  const noRecipe = d.lines.filter((l) => !l.recipe_id);
  const usedValue = d.used.reduce((a, u) => a + Number(u.qty) * Number(u.unit_cost), 0);
  return (
    <div className="w-full space-y-4">
      {sp.saved && <PostedToast text={t('sales.savedNumber', { number: e.number })} />}
      <PageHeader back={<BackLink href="/sales">{t('sales.title')}</BackLink>} title={e.number} icon="chef" subtitle={`${e.outlet} · ${fmtDate(e.business_date, t.locale)} · ${salesSource(t, e.source)}${e.external_ref ? ` ${e.external_ref}` : ''}`}
        action={e.status === 'reversed' ? <Badge tone="gray">{t('sales.reversed')}</Badge> : <Badge tone="green">{t('sales.posted')}</Badge>} />
      <div className="flex flex-wrap gap-2 print:hidden"><DocumentButtons href={printHref('sale', id)} title={t('sales.receipt', { number: e.number })} /></div>
      {e.status === 'reversed' && <Alert title={t('sales.reversed')}>{t('sales.reversedBody', { note: e.status_note, name: e.status_name, when: fmtDateTime(e.status_at, t.locale) })}</Alert>}
      {noRecipe.length > 0 && can(ctx.permissions, 'recipes.manage') && (
        <Alert tone="amber" title={t('sales.noRecipe')}>{t('sales.noRecipeBody', { items: noRecipe.map((l) => l.name).join(', ') })} <Link href="/recipes" className="underline">{t('sales.addRecipes')}</Link>.</Alert>
      )}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[[t('sales.col.sales'), e.net], [t('sales.cash'), e.cash], [t('sales.upi'), e.upi], [t('sales.cardOther'), Number(e.card) + Number(e.other)]].map(([l, v]) => (
          <Card key={String(l)}><p className="text-sm text-muted">{l}</p><p className="font-display text-xl font-extrabold text-brand-800 [overflow-wrap:anywhere]">{inr2(v)}</p></Card>
        ))}
      </div>
      <Card className="scroll-x p-0 sm:p-0">
        <table className="w-full min-w-max text-sm">
          <thead className="bg-brand-50/60 text-left text-brand-800"><tr className="whitespace-nowrap">
            <th className="px-4 py-2.5">{t('sales.col.item')}</th><th className="px-3 py-2.5 text-right">{t('sales.col.sold')}</th><th className="px-3 py-2.5 text-right">{t('sales.col.rate')}</th><th className="px-3 py-2.5 text-right">{t('common.amount')}</th><th className="px-4 py-2.5">{t('sales.col.recipe')}</th></tr></thead>
          <tbody className="divide-y divide-line">
            {d.lines.map((l) => (
              <tr key={l.id} className="whitespace-nowrap">
                <td className="px-4 py-2.5 font-semibold">{l.name}</td><td className="px-3 py-2.5 text-right tabular-nums">{fmtQty(Number(l.qty))} {l.unit}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{inr2(l.rate)}</td><td className="px-3 py-2.5 text-right tabular-nums">{inr2(l.amount)}</td>
                <td className="px-4 py-2.5">{l.version ? `v${l.version}` : <span className="text-saffron-700">{t('sales.none')}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="ml-auto max-w-xs space-y-1 px-4 py-3 text-sm">
          <div className="flex justify-between gap-3"><dt>{t('sales.atMenuPrice')}</dt><dd className="tabular-nums">{inr2(e.gross)}</dd></div>
          {Number(e.discount) > 0 && <div className="flex justify-between gap-3"><dt>{t('sales.discount')}</dt><dd className="tabular-nums">− {inr2(e.discount)}</dd></div>}
          <div className="flex justify-between gap-3 font-semibold"><dt>{t('sales.col.sales')}</dt><dd className="tabular-nums">{inr2(e.net)}</dd></div>
          <div className="flex justify-between gap-3 text-muted"><dt>{t('sales.gstIncluded')}</dt><dd className="tabular-nums">{inr2(e.tax)}</dd></div>
        </dl>
      </Card>
      {d.used.length > 0 && (
        <section>
          <SectionTitle>{t('sales.shouldUsedByRecipe')}</SectionTitle>
          <Card className="p-0 sm:p-0">
            <ul className="divide-y divide-line">
              {d.used.map((u) => (
                <li key={u.name} className="flex flex-wrap justify-between gap-x-3 px-4 py-2.5 text-sm"><span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{u.name}</span>
                  <span className="ml-auto tabular-nums">{fmtQty(Number(u.qty))} {u.unit} · {inr2(Number(u.qty) * Number(u.unit_cost))}</span></li>
              ))}
            </ul>
          </Card>
          <p className="mt-2 text-right text-sm text-muted">{t('sales.materialCost', { amount: inr2(usedValue) })}{Number(e.net) > 0 ? ` · ${t('sales.pctBeforeGst', { pct: (usedValue / (Number(e.net) - Number(e.tax)) * 100).toFixed(0) })}` : ''}</p>
        </section>
      )}
      <Card><p className="text-sm text-muted [overflow-wrap:anywhere]">{t('sales.enteredBy', { when: fmtDateTime(e.created_at, t.locale), by: e.by ?? 'POS' })}{e.notes ? ` · “${e.notes}”` : ''}</p></Card>
      {e.status === 'posted' && can(ctx.permissions, 'sales.record') && (
        <Card><SectionTitle>{t('sales.entryWrong')}</SectionTitle>
          <p className="mb-3 text-sm text-muted">{t('sales.entryWrongBody')}</p>
          <DecisionForm action={reverseSalesAction} hidden={{ id: e.id }} notePlaceholder={t('sales.whatWrong')}
            decisions={[{ value: 'reverse', label: t('sales.reverseEntry'), variant: 'danger', confirm: t('sales.reverseConfirm') }]} /></Card>
      )}
    </div>
  );
}
