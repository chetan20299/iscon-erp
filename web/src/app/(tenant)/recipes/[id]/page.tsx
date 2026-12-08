import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { saveRecipeAction } from '@/app/actions/sales';
import { RecipeForm } from '@/components/sales-forms';
import { PostedToast } from '@/components/stock-forms';
import { Badge, BackLink, Card, PageHeader, SectionTitle, fmtDateTime } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n/server';
import { stockCatalog } from '@/lib/inventory';
import { can } from '@/lib/permissions';
import { requireTenant } from '@/lib/session';
import { fmtQty } from '@/lib/units';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('sales.recipe.title') };
}

export default async function RecipePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  const ctx = await requireTenant(undefined, 'recipes');
  const t = await getT();
  const manage = can(ctx.permissions, 'recipes.manage');
  if (!manage && !can(ctx.permissions, 'products.view')) redirect('/no-access');
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const sp = await searchParams;
  const d = await withTenant(ctx, async (tx) => {
    const [p] = await tx`SELECT p.id, p.name, p.selling_price, p.is_sellable, u.code AS unit FROM products p JOIN units u ON u.id = p.stock_unit_id WHERE p.id = ${id}`;
    if (!p?.is_sellable) return null;
    const versions = await tx`SELECT r.*, u.full_name AS by,
        (SELECT json_agg(json_build_object('productId', l.product_id, 'unitId', l.unit_id, 'qty', l.qty, 'wastage', l.wastage_percent, 'name', m.name, 'unit', un.code) ORDER BY l.line_no)
         FROM recipe_lines l JOIN products m ON m.id = l.product_id JOIN units un ON un.id = l.unit_id WHERE l.recipe_id = r.id) AS lines
      FROM recipes r LEFT JOIN users u ON u.id = r.created_by WHERE r.product_id = ${id} ORDER BY r.version DESC`;
    // Recipes are written in the usage unit by default.
    const use = new Map((await tx<{ id: string; consumption_unit_id: string }[]>`SELECT id, consumption_unit_id FROM products`).map((r) => [r.id, r.consumption_unit_id]));
    const catalog = manage ? (await stockCatalog(tx)).map((c) => ({ ...c, defaultUnitId: use.get(c.id) ?? c.defaultUnitId })) : [];
    return { p, versions, catalog };
  });
  if (!d) notFound();
  const { p } = d;
  type Line = { productId: string; unitId: string; qty: string; wastage: string; name: string; unit: string };
  const active = d.versions.find((v) => v.status === 'active');
  return (
    <div className="w-full space-y-4">
      {sp.saved && <PostedToast text={t('sales.recipe.savedVersion', { version: active?.version })} />}
      <PageHeader back={<BackLink href="/recipes">{t('sales.tab.recipes')}</BackLink>} title={p.name} icon="chef"
        subtitle={active ? t('sales.recipe.subtitle', { version: active.version, qty: fmtQty(Number(active.yield_qty)), unit: p.unit }) : t('sales.recipes.noRecipeYet')}
        action={active ? <Badge tone="green">{t('common.active')}</Badge> : <Badge tone="red">{t('sales.noRecipe')}</Badge>} />
      {manage ? (
        <RecipeForm action={saveRecipeAction} productId={p.id} unit={p.unit} price={p.selling_price == null ? null : Number(p.selling_price)} catalog={d.catalog}
          yieldQty={active ? Number(active.yield_qty) : 1} notes={active?.notes ?? ''}
          lines={((active?.lines ?? []) as Line[]).map((l) => ({ productId: l.productId, unitId: l.unitId, qty: String(Number(l.qty)), wastage: Number(l.wastage) ? String(Number(l.wastage)) : '' }))} />
      ) : active && (
        <Card><ul className="divide-y divide-line">
          {(active.lines as Line[]).map((l) => <li key={l.productId} className="flex flex-wrap justify-between gap-x-3 py-2"><span className="min-w-0 [overflow-wrap:anywhere]">{l.name}</span><span className="ml-auto">{fmtQty(Number(l.qty))} {l.unit}</span></li>)}
        </ul></Card>
      )}
      {d.versions.length > 0 && (
        <section>
          <SectionTitle>{t('sales.recipe.versions')}</SectionTitle>
          <Card className="p-0 sm:p-0">
            <ul className="divide-y divide-line">
              {d.versions.map((v) => (
                <li key={v.id} className="px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 font-semibold">{t('sales.recipe.version', { version: v.version })} <span className="font-normal text-muted">· {fmtDateTime(v.created_at, t.locale)} · {v.by ?? '—'}</span></span>
                    {v.status === 'active' ? <Badge tone="green">{t('common.active')}</Badge> : <Badge tone="gray">{t('sales.recipe.until', { when: fmtDateTime(v.retired_at, t.locale) })}</Badge>}
                  </div>
                  <p className="mt-1 text-sm text-muted [overflow-wrap:anywhere]">{t('sales.recipe.makes', { qty: fmtQty(Number(v.yield_qty)), lines: ((v.lines ?? []) as Line[]).map((l) => `${l.name} ${fmtQty(Number(l.qty))} ${l.unit}`).join(', ') })}</p>
                </li>
              ))}
            </ul>
          </Card>
        </section>
      )}
    </div>
  );
}
