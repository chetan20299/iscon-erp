import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { AutoPrint, PrintButton } from '@/components/client';
import { Icon } from '@/components/icon';
import { Alert, BackLink, Card, EmptyState, PageHeader, StatTile, buttonClass, cx, fmtDate, fmtDateTime, inr, inr2, inputClass } from '@/components/ui';
import { withTenant } from '@/lib/db';
import type { Locale } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';
import { myLocations } from '@/lib/inventory';
import { can } from '@/lib/permissions';
import { EXPIRY_DAYS, REPORTS, parseFilters, reportAccess, runReport, type ColType, type Filters } from '@/lib/reports';
import { hit } from '@/lib/ratelimit';
import { outletScope } from '@/lib/scope';
import { requireTenant, type TenantContext } from '@/lib/session';
import type { Tx } from '@/lib/db';

const SCREEN_ROWS = 300;

export async function generateMetadata({ params }: { params: Promise<{ name: string }> }): Promise<Metadata> {
  const { name } = await params;
  const t = await getT();
  return { title: Object.hasOwn(REPORTS, name) ? t.dyn(`finance.r.${REPORTS[name].title}`, REPORTS[name].title) : t('finance.rep.report') };
}

const fmt = (v: unknown, type?: ColType, locale?: Locale) => {
  if (v == null || v === '') return '—';
  switch (type) {
    case 'money': return inr2(v as number);
    case 'qty': return Number(v).toLocaleString('en-IN', { maximumFractionDigits: 3 });
    case 'pct': return `${Number(v).toFixed(1)}%`;
    case 'int': return Number(v).toLocaleString('en-IN');
    case 'date': return fmtDate(String(v), locale);
    default: return String(v);
  }
};

async function options(tx: Tx, ctx: TenantContext, f: string[]) {
  const o = f.includes('outlet') ? await tx<{ id: string; name: string }[]>`SELECT o.id, o.name FROM outlets o WHERE ${outletScope(tx, ctx)} ORDER BY o.name` : [];
  const w = f.includes('warehouse') ? (await myLocations(tx, ctx)).filter((l) => l.type === 'warehouse') : [];
  const v = f.includes('vendor') ? await tx<{ id: string; name: string }[]>`SELECT id, name FROM vendors ORDER BY name` : [];
  const p = f.includes('product') ? await tx<{ id: string; name: string }[]>`SELECT id, name FROM products WHERE status = 'active' ORDER BY name LIMIT 2000` : [];
  return { o, w, v, p };
}

function Select({ name, label, value, items, all }: { name: string; label: string; value?: string; items: { id: string; name: string }[]; all: string }) {
  return (
    <label className="min-w-[10rem] flex-1">
      <span className="mb-1 block text-sm font-semibold">{label}</span>
      <select name={name} defaultValue={value ?? ''} className={inputClass()}>
        <option value="">{all}</option>
        {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
      </select>
    </label>
  );
}

const query = (f: Filters, keys: string[], extra: Record<string, string> = {}) => new URLSearchParams(Object.entries({
  ...(keys.includes('dates') ? { from: f.from, to: f.to } : {}), ...(keys.includes('days') ? { days: String(f.days) } : {}),
  outlet: keys.includes('outlet') ? f.outlet : undefined, warehouse: keys.includes('warehouse') ? f.warehouse : undefined,
  vendor: keys.includes('vendor') ? f.vendor : undefined, product: keys.includes('product') ? f.product : undefined, ...extra,
}).filter(([, v]) => v) as [string, string][]).toString();

export default async function ReportPage({ params, searchParams }: { params: Promise<{ name: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireTenant('reports.view', 'reports_basic');
  const { name } = await params;
  const access = reportAccess(ctx, name);
  if (!access.ok) {
    if (access.reason === 'not_found') notFound();
    redirect(access.reason === 'plan' ? `/upgrade?feature=${access.feature}` : '/no-access');
  }
  const def = REPORTS[name];
  const t = await getT();
  const r = (s: string) => { const m = /^Expiring in (\d+) days$/.exec(s); return m ? t('finance.rep.expiringIn', { days: m[1] }) : t.dyn(`finance.r.${s}`, s); };
  const all = t('common.all');
  const sp = await searchParams;
  const f = parseFilters(sp);
  // ?print=1 (opened by "Download PDF"): every row up to ROW_CAP, same cap as CSV / Excel, and the print dialog opens
  // by itself. Rendering that many rows is heavy, so it shares the export rate limit.
  // Every row is an export, so it needs reports.export like CSV / Excel; others print the rows on screen.
  const canExport = can(ctx.permissions, 'reports.export');
  const print = sp.print === '1' && canExport;
  if (print && !(await hit(`export:${ctx.userId}`, 30, 60)).ok) {
    return <Alert tone="amber" title={t('finance.rep.printWait')}><BackLink href={`/reports/${name}?${query(f, def.filters)}`}>{r(def.title)}</BackLink></Alert>;
  }
  const { data, opt, biz } = await withTenant(ctx, async (tx) => ({
    data: await runReport(tx, ctx, name, f), opt: await options(tx, ctx, def.filters),
    biz: (await tx<{ name: string; logo: string | null }[]>`SELECT name, logo_document_id AS logo FROM tenants WHERE id = current_tenant_id()`)[0],
  }));
  const shown = print ? data.rows : data.rows.slice(0, SCREEN_ROWS);
  const max = Math.max(0, ...(data.chart ?? []).map((c) => c.value));
  const has = (k: string) => def.filters.includes(k as never);
  // Printed (PDF) header: which filters made this report.
  const pick = (items: { id: string; name: string }[], id?: string) => items.find((i) => i.id === id)?.name ?? all;
  const used = [
    has('dates') && t('finance.rep.range', { from: fmtDate(f.from, t.locale), to: fmtDate(f.to, t.locale) }), has('days') && t('finance.rep.expiringWithin', { days: f.days }),
    has('outlet') && t('finance.rep.outletIs', { name: pick(opt.o, f.outlet) }), has('warehouse') && t('finance.rep.warehouseIs', { name: pick(opt.w, f.warehouse) }),
    has('vendor') && t('finance.rep.vendorIs', { name: pick(opt.v, f.vendor) }), has('product') && t('finance.rep.productIs', { name: pick(opt.p, f.product) }),
  ].filter(Boolean).join(' · ');
  const wide = data.columns.length > 6;

  return (
    <>
      {print && <AutoPrint />}
      {/* PDF: the browser's print dialog ("Save as PDF"). A4, landscape for wide tables; menus, filters and buttons are hidden;
          page numbers in the bottom margin (Chrome / Edge 131+; other browsers just leave them out). */}
      <style>{`@page { size: A4 ${wide ? 'landscape' : 'portrait'}; margin: 12mm 10mm 14mm; @bottom-right { content: "Page " counter(page) " of " counter(pages); font-size: 8pt; color: #666; } }
@media print {
  .report-table { min-width: 0 !important; width: 100%; font-size: ${wide ? 8 : 9}pt; }
  .report-table td, .report-table th { padding: 2px 5px; white-space: normal; overflow-wrap: break-word; }
  .report-table thead { display: table-header-group; }
}`}</style>
      <div className="mb-3 hidden items-center gap-3 border-b border-line pb-2 print:flex">
        {biz.logo && /* eslint-disable-next-line @next/next/no-img-element -- private same-origin file */
          <img src={`/api/v1/documents/${biz.logo}`} alt="" className="h-10 w-auto max-w-[8rem] object-contain" />}
        <p className="min-w-[10rem] flex-1 font-display text-lg font-bold">{biz.name}</p>
        <p className="text-right text-xs">{t('finance.rep.generated', { when: fmtDateTime(new Date(), t.locale) })}</p>
      </div>
      <PageHeader title={r(def.title)} subtitle={<>{r(def.desc)}{used && <span className="hidden print:block">{t('finance.rep.filters', { list: used })}</span>}</>}
        back={<BackLink href="/reports">{t('finance.rep.title')}</BackLink>}
        action={<div className="flex flex-wrap gap-2 print:hidden">
          {can(ctx.permissions, 'reports.export') && <>
            <a href={`/api/v1/reports/${name}?${query(f, def.filters, { format: 'csv' })}`} download className={buttonClass('secondary')}><Icon name="list" className="h-5 w-5" />CSV</a>
            <a href={`/api/v1/reports/${name}?${query(f, def.filters, { format: 'xlsx' })}`} download className={buttonClass('secondary')}><Icon name="grid" className="h-5 w-5" />Excel</a>
          </>}
          {print || !canExport ? <PrintButton label={t('common.downloadPdf')} />
            : <a href={`/reports/${name}?${query(f, def.filters, { print: '1' })}`} target="_blank" rel="noopener" className={buttonClass('secondary')}><Icon name="receipt" className="h-5 w-5" />{t('common.downloadPdf')}</a>}
        </div>} />

      <form className="mb-5 flex flex-wrap items-end gap-3 rounded-2xl border border-line bg-white p-4 shadow-card print:hidden">
        {has('dates') && <>
          <label className="min-w-[9rem] flex-1"><span className="mb-1 block text-sm font-semibold">{t('finance.rep.from')}</span><input type="date" name="from" defaultValue={f.from} className={inputClass()} /></label>
          <label className="min-w-[9rem] flex-1"><span className="mb-1 block text-sm font-semibold">{t('finance.rep.to')}</span><input type="date" name="to" defaultValue={f.to} className={inputClass()} /></label>
        </>}
        {has('days') && (
          <label className="min-w-[10rem] flex-1"><span className="mb-1 block text-sm font-semibold">{t('finance.rep.expiring')}</span>
            <select name="days" defaultValue={String(f.days)} className={inputClass()}>{EXPIRY_DAYS.map((d) => <option key={d} value={d}>{t('finance.rep.days', { days: d })}</option>)}</select></label>
        )}
        {has('outlet') && <Select name="outlet" label={t('finance.rep.outlet')} value={f.outlet} items={opt.o} all={all} />}
        {has('warehouse') && opt.w.length > 0 && <Select name="warehouse" label={t('finance.rep.warehouse')} value={f.warehouse} items={opt.w} all={all} />}
        {has('vendor') && <Select name="vendor" label={t('finance.rep.vendor')} value={f.vendor} items={opt.v} all={all} />}
        {has('product') && <Select name="product" label={t('finance.rep.product')} value={f.product} items={opt.p} all={all} />}
        <button className={cx(buttonClass('primary'), 'w-full sm:w-auto')}><Icon name="search" className="h-5 w-5" />{t('finance.rep.show')}</button>
      </form>

      {data.tiles.length > 0 && (
        <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
          {data.tiles.map((x) => <StatTile key={x.label} label={r(x.label)} tone={x.tone} value={typeof x.value === 'number' ? (x.type === 'money' ? inr(x.value) : fmt(x.value, x.type, t.locale)) : x.value} />)}
        </div>
      )}

      {data.chart && data.chart.length > 0 && max > 0 && (
        <Card className="mb-5 break-inside-avoid">
          <h2 className="mb-3 font-display text-lg font-bold text-brand-800">{data.chartTitle && r(data.chartTitle)}</h2>
          <ul className="space-y-1.5">
            {data.chart.map((c) => (
              <li key={c.label} className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] items-center gap-x-3 gap-y-0.5 text-sm sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_7rem]">
                <span className="truncate" title={c.label}>{data.chartType === 'money' && /^\d{4}-\d{2}-\d{2}$/.test(c.label) ? fmtDate(c.label, t.locale) : c.label}</span>
                <span className="h-3 overflow-hidden rounded-full bg-brand-50" aria-hidden="true">
                  <span className="block h-3 rounded-full bg-saffron-500 print:bg-stone-500" style={{ width: `${Math.max(0, c.value) / max * 100}%` }} />
                </span>
                <span className="col-span-2 text-right tabular-nums text-muted sm:col-span-1">{data.chartType === 'money' ? inr(c.value) : fmt(c.value, data.chartType, t.locale)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {data.truncated && <div className="mb-4"><Alert tone="amber" title={t('finance.rep.tooMany')}>{t('finance.rep.tooManyBody', { count: data.rows.length })}</Alert></div>}
      {shown.length === 0 ? <EmptyState title={t('finance.rep.nothing')} icon="chart">{t('finance.rep.nothingBody')}</EmptyState> : (
        <Card className="p-0 sm:p-0">
          <div className="scroll-x print:overflow-visible">
            <table className="report-table w-full min-w-max text-left text-sm">
              <thead className="border-b border-line bg-brand-50/60 text-brand-700">
                <tr>{data.columns.map((c) => <th key={c.key} scope="col" className={cx('whitespace-nowrap px-3 py-2.5 font-semibold', c.type && c.type !== 'text' && c.type !== 'date' && 'text-right')}>{r(c.label)}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shown.map((row, i) => (
                  <tr key={i} className="break-inside-avoid">
                    {data.columns.map((c) => <td key={c.key} className={cx('whitespace-nowrap px-3 py-2', c.type && c.type !== 'text' && c.type !== 'date' && 'text-right tabular-nums')}>{fmt(row[c.key], c.type, t.locale)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      {data.rows.length > shown.length && (
        <p className="mt-3 text-sm text-muted">{t('finance.rep.showingFirst', { shown: SCREEN_ROWS, count: data.rows.length })}</p>
      )}
    </>
  );
}
