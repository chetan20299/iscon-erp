// Report export: GET /api/v1/reports/{name}?format=csv|xlsx&from&to&outlet&warehouse&vendor&product&days
// Session cookie auth. Needs reports.view + reports.export, the report's own rule and plan, and runs through
// withTenant so RLS and outlet / warehouse scope apply exactly as on screen. At most ROW_CAP rows.
import { withTenant } from '@/lib/db';
import { toCsv, toXlsx } from '@/lib/export';
import { can } from '@/lib/permissions';
import { REPORTS, ROW_CAP, exportCell, parseFilters, reportAccess, runReport } from '@/lib/reports';
import { limited } from '@/lib/ratelimit';
import { getTenantContext } from '@/lib/session';

const fail = (status: number, error: string) => Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(req: Request, { params }: { params: Promise<{ name: string }> }) {
  const ctx = await getTenantContext();
  if (!ctx) return fail(401, 'not_logged_in');
  if (ctx.membershipStatus !== 'active' || ctx.tenant.status !== 'active' || ctx.user.mustChangePassword) return fail(403, 'not_allowed');
  const slow = await limited(`export:${ctx.userId}`, 30, 60); // exports are heavy: 30 a minute per person
  if (slow) return slow;
  const { name } = await params;
  const access = reportAccess(ctx, name);
  if (!access.ok) return access.reason === 'not_found' ? fail(404, 'unknown_report') : access.reason === 'plan' ? fail(402, `plan_needs_${access.feature}`) : fail(403, 'not_allowed');
  if (!can(ctx.permissions, 'reports.export')) return fail(403, 'not_allowed');

  const url = new URL(req.url);
  const format = url.searchParams.get('format') ?? 'csv';
  if (format !== 'csv' && format !== 'xlsx') return fail(400, 'format_must_be_csv_or_xlsx');
  const f = parseFilters(Object.fromEntries(url.searchParams));
  const data = await withTenant(ctx, (tx) => runReport(tx, ctx, name, f, ROW_CAP));

  const header = data.columns.map((c) => c.label);
  const rows = data.rows.map((r) => data.columns.map((c) => exportCell(r[c.key], c.type)));
  if (data.truncated) rows.push([`Only the first ${ROW_CAP} rows are included. Narrow the dates or filters for the rest.`]);
  const file = `${name}_${f.from}_${f.to}.${format}`;
  const headers = {
    'Content-Disposition': `attachment; filename="${file}"`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  return format === 'csv'
    ? new Response(toCsv(header, rows), { headers: { ...headers, 'Content-Type': 'text/csv; charset=utf-8' } })
    : new Response(new Uint8Array(toXlsx(REPORTS[name].title, header, rows)), {
        headers: { ...headers, 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } });
}
