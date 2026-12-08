// Full data export for the business owner: a .zip with one CSV per table (Excel opens it directly).
// Reuses the dependency-free zip/CSV writers from lib/export. Owner (Brand Admin) only, once per 10 minutes, audited.
// Works while the account is read-only: leaving with your data must always be possible.
import { withTenant } from '@/lib/db';
import { toCsv, zip, type Cell } from '@/lib/export';
import { auditEvent, requireTenant } from '@/lib/session';

export const dynamic = 'force-dynamic';

const SKIP_TABLES = new Set(['sessions', 'login_attempts', 'document_blobs']); // secrets / binary file bodies
const SECRET_COL = /hash|secret|token|password/i;

const cell = (v: unknown): Cell =>
  v == null ? null : v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : typeof v === 'number' ? v : String(v);

// ponytail: builds the whole zip in memory (fine to ~100 MB of data); stream per table if a business outgrows that.
export async function POST(req: Request) {
  const back = (to: string) => Response.redirect(new URL(to, req.url), 303); // 303: the browser follows with GET
  // billing.manage is held by every Brand Admin and stays allowed in read-only mode.
  const ctx = await requireTenant('billing.manage');
  if (ctx.role.code !== 'brand_admin') return back('/settings?export=owner');

  const recent = await withTenant(ctx, async (tx) => (await tx`
    SELECT 1 FROM audit_logs WHERE tenant_id = ${ctx.tenantId} AND action = 'data.export' AND created_at > now() - interval '10 minutes' LIMIT 1`).length > 0);
  if (recent) return back('/settings?export=wait');

  const files = await withTenant(ctx, async (tx) => {
    // Every table with a tenant_id that this role may read; RLS plus the explicit filter keep it to this business.
    const tables = await tx<{ name: string }[]>`
      SELECT c.relname AS name FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND has_table_privilege(c.oid, 'SELECT')
      ORDER BY 1`;
    const out: [string, string][] = [];
    const add = (name: string, rows: Record<string, unknown>[]) => {
      if (!rows.length) return;
      const cols = Object.keys(rows[0]).filter((c) => !SECRET_COL.test(c));
      out.push([`${name}.csv`, toCsv(cols, rows.map((r) => cols.map((c) => cell(r[c]))))]);
    };
    add('business', await tx`SELECT * FROM tenants WHERE id = ${ctx.tenantId}`);
    add('people', await tx`SELECT u.id, u.email, u.full_name, u.phone, u.status, u.created_at FROM users u
                           WHERE u.id IN (SELECT user_id FROM memberships WHERE tenant_id = ${ctx.tenantId})`);
    for (const { name } of tables) {
      if (SKIP_TABLES.has(name)) continue;
      add(name, await tx`SELECT * FROM ${tx(name)} WHERE tenant_id = ${ctx.tenantId}`);
    }
    return out;
  });

  await auditEvent({ tenantId: ctx.tenantId, userId: ctx.userId, action: 'data.export', entity: 'tenants', entityId: ctx.tenantId,
    data: { tables: files.length } });
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  return new Response(new Uint8Array(zip(files)), {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="data-export-${day}.zip"`,
      'cache-control': 'no-store',
    },
  });
}
