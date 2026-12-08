// Phase 7 risk checks: variance and fraud rules over sales, recipe use, stock, outlet orders, payments and expenses.
// Every rule is one SQL INSERT … SELECT into risk_alerts. UNIQUE (rule, subject, period_start) + ON CONFLICT DO NOTHING
// make a run idempotent: running the checks again the same week creates nothing new.
// Runs inside withTenant, so RLS keeps every query inside one business.
import type { Tx } from './db';

export type Severity = 'low' | 'medium' | 'high';
export const RISK_RULES = [
  { code: 'material_overuse', label: 'Material used above recipe', unit: '%', threshold: 15, severity: 'high',
    help: 'An outlet used a material this much more than its sales should have used (this week).' },
  { code: 'wastage_high', label: 'High wastage', unit: '%', threshold: 5, severity: 'medium',
    help: 'Wastage at an outlet is more than this share of the material it received (this week).' },
  { code: 'no_sales', label: 'No sales entered', unit: 'days', threshold: 2, severity: 'medium',
    help: 'An active outlet has entered no sales for this many days.' },
  { code: 'sales_drop', label: 'Sales dropped', unit: '%', threshold: 30, severity: 'medium',
    help: 'Sales in the last 7 days are this much lower than in the 7 days before.' },
  { code: 'count_difference', label: 'Big stock count difference', unit: '₹', threshold: 1000, severity: 'medium',
    help: 'A stock count differs from the system stock by more than this value.' },
  { code: 'backdated_entry', label: 'Late (backdated) sales entry', unit: 'days', threshold: 3, severity: 'medium',
    help: 'Sales entered more than this many days after the sales date. When a lock date is set (Settings), sales dated on or before it but entered after it instead.' },
  { code: 'many_reversals', label: 'Many reversals by one person', unit: 'entries', threshold: 5, severity: 'medium',
    help: 'One person reversed at least this many sales or stock entries in a week.' },
  { code: 'short_receipts', label: 'Short or damaged deliveries', unit: 'orders', threshold: 3, severity: 'medium',
    help: 'Outlets reported short or damaged material from the same warehouse at least this many times in 30 days.' },
  { code: 'bounced_payment', label: 'Payment bounced', unit: 'payments', threshold: 1, severity: 'high',
    help: 'At least this many payments from one outlet were marked bounced this week.' },
  { code: 'cash_share', label: 'Unusually high cash share', unit: '% points', threshold: 25, severity: 'low',
    help: 'Cash share of sales this week is this many points above the outlet’s previous 4 weeks.' },
  { code: 'expense_budget', label: 'Expenses above budget', unit: '%', threshold: 20, severity: 'medium',
    help: 'Approved expenses this month are this much above the budget for a category and place.' },
] as const satisfies readonly { code: string; label: string; unit: string; threshold: number; severity: Severity; help: string }[];
export type RuleCode = (typeof RISK_RULES)[number]['code'];
export const ruleLabel = (code: string) => RISK_RULES.find((r) => r.code === code)?.label ?? code;

export const SEVERITY_TONE = { high: 'red', medium: 'amber', low: 'blue' } as const;
export const STATUS_LABEL: Record<string, string> = { open: 'Open', investigating: 'Investigating', resolved: 'Resolved', dismissed: 'Dismissed' };
export const STATUS_TONE = { open: 'red', investigating: 'amber', resolved: 'green', dismissed: 'gray' } as const;
/** Evidence stored with each alert: facts as label/value pairs, links to the records behind it. */
export type Evidence = { facts?: [string, string][]; links?: { label: string; href: string }[] };

const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (day: string, n: number) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
/** Monday of the week that holds the day before `day`. Using the day before means a Monday run still
 *  covers Sunday, and its alerts share the previous week's period (so they de-duplicate with it). */
export function periodStart(day: string) {
  const d = new Date(`${addDays(day, -1)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return iso(d);
}

/** Adds any rule this business does not have yet, with the default threshold. */
export async function ensureRules(tx: Tx) {
  await tx`INSERT INTO risk_rules (tenant_id, code, threshold, severity)
    SELECT current_tenant_id(), c, t, s FROM unnest(${RISK_RULES.map((r) => r.code)}::text[], ${RISK_RULES.map((r) => r.threshold)}::numeric[],
      ${RISK_RULES.map((r) => r.severity)}::text[]) AS x(c, t, s)
    ON CONFLICT (tenant_id, code) DO NOTHING`;
}

const money = (tx: Tx, expr: string) => tx.unsafe(`'₹' || to_char(${expr}, 'FM99,99,99,990.00')`);
const IST = (col: string) => `(${col} AT TIME ZONE 'Asia/Kolkata')::date`;

/** Each rule returns rows of (subject_key, period_start, outlet_id, title, evidence). */
function ruleQuery(tx: Tx, code: RuleCode, x: number, day: string, ws: string, hasExpenses: boolean) {
  switch (code) {
    case 'material_overuse': return tx`
      WITH t AS (SELECT e.outlet_id, c.product_id, sum(c.qty) AS qty FROM sales_consumption c JOIN sales_entries e ON e.id = c.entry_id
                 WHERE e.status = 'posted' AND e.business_date BETWEEN ${ws} AND ${day} GROUP BY 1, 2),
           a AS (SELECT l.location_id AS outlet_id, l.product_id, -sum(l.qty) AS qty, -sum(l.value) AS value
                 FROM stock_ledger l JOIN stock_movements m ON m.id = l.movement_id LEFT JOIN stock_movements o ON o.id = m.reverses_movement_id
                 WHERE l.location_type = 'outlet' AND coalesce(o.movement_type, m.movement_type) IN ('issue','count','adjustment')
                   AND ${tx.unsafe(IST('l.created_at'))} BETWEEN ${ws} AND ${day} GROUP BY 1, 2)
      SELECT 'outlet:' || t.outlet_id || ':product:' || t.product_id AS subject_key, ${ws}::date AS period_start, t.outlet_id,
             o.name || ': ' || p.name || ' used ' || round((a.qty - t.qty) / t.qty * 100) || '% above recipe' AS title,
             jsonb_build_object('facts', jsonb_build_array(
               jsonb_build_array('Outlet', o.name), jsonb_build_array('Material', p.name),
               jsonb_build_array('Should have used (recipe)', round(t.qty, 3) || ' ' || u.code), jsonb_build_array('Actually used', round(a.qty, 3) || ' ' || u.code),
               jsonb_build_array('Above recipe', round((a.qty - t.qty) / t.qty * 100, 1) || '%'),
               jsonb_build_array('Value of extra use', ${money(tx, 'CASE WHEN a.qty > 0 THEN (a.qty - t.qty) * a.value / a.qty ELSE 0 END')}),
               jsonb_build_array('Period', ${`${ws} to ${day}`}::text)),
               'links', jsonb_build_array(jsonb_build_object('label', 'Used vs recipe', 'href', '/sales/consumption?outlet=' || t.outlet_id || '&from=' || ${ws} || '&to=' || ${day}))) AS evidence
      FROM t JOIN a USING (outlet_id, product_id) JOIN outlets o ON o.id = t.outlet_id JOIN products p ON p.id = t.product_id JOIN units u ON u.id = p.stock_unit_id
      WHERE t.qty > 0 AND a.qty > t.qty * (1 + ${x}::numeric / 100)`;

    case 'wastage_high': return tx`
      WITH w AS (
        SELECT l.location_id AS outlet_id,
               coalesce(-sum(l.value) FILTER (WHERE coalesce(o.movement_type, m.movement_type) = 'wastage'), 0) AS wasted,
               coalesce(sum(l.value) FILTER (WHERE coalesce(o.movement_type, m.movement_type) IN ('order_receipt','stock_in','transfer','opening','grn')), 0) AS received
        FROM stock_ledger l JOIN stock_movements m ON m.id = l.movement_id LEFT JOIN stock_movements o ON o.id = m.reverses_movement_id
        WHERE l.location_type = 'outlet' AND ${tx.unsafe(IST('l.created_at'))} BETWEEN ${ws} AND ${day} GROUP BY 1)
      SELECT 'outlet:' || w.outlet_id AS subject_key, ${ws}::date AS period_start, w.outlet_id,
             o.name || ': wastage ' || round(w.wasted / w.received * 100, 1) || '% of material received' AS title,
             jsonb_build_object('facts', jsonb_build_array(
               jsonb_build_array('Outlet', o.name), jsonb_build_array('Wastage value', ${money(tx, 'w.wasted')}),
               jsonb_build_array('Material received', ${money(tx, 'w.received')}), jsonb_build_array('Wastage share', round(w.wasted / w.received * 100, 1) || '%'),
               jsonb_build_array('Period', ${`${ws} to ${day}`}::text)),
               'links', jsonb_build_array(jsonb_build_object('label', 'Wastage entries', 'href', '/stock/movements?type=wastage'))) AS evidence
      FROM w JOIN outlets o ON o.id = w.outlet_id
      WHERE w.received > 0 AND w.wasted > w.received * ${x}::numeric / 100`;

    case 'no_sales': return tx`
      SELECT 'outlet:' || o.id AS subject_key, ${ws}::date AS period_start, o.id AS outlet_id,
             o.name || ': no sales entered for ' || ${x}::int || ' days' AS title,
             jsonb_build_object('facts', jsonb_build_array(
               jsonb_build_array('Outlet', o.name),
               jsonb_build_array('Last sales date', coalesce((SELECT to_char(max(e.business_date), 'YYYY-MM-DD') FROM sales_entries e WHERE e.outlet_id = o.id AND e.status = 'posted'), 'never')),
               jsonb_build_array('Days checked', (${day}::date - ${x}::int) || ' to ' || (${day}::date - 1))),
               'links', jsonb_build_array(jsonb_build_object('label', 'Sales', 'href', '/sales'))) AS evidence
      FROM outlets o
      WHERE o.status = 'active' AND coalesce(o.opened_on, ${tx.unsafe(IST('o.created_at'))}) <= ${day}::date - ${x}::int
        AND NOT EXISTS (SELECT 1 FROM sales_entries e WHERE e.outlet_id = o.id AND e.status = 'posted'
                        AND e.business_date BETWEEN ${day}::date - ${x}::int AND ${day}::date - 1)`;

    case 'sales_drop': return tx`
      WITH s AS (
        SELECT o.id AS outlet_id, o.name,
               coalesce(sum(e.net) FILTER (WHERE e.business_date BETWEEN ${day}::date - 7 AND ${day}::date - 1), 0) AS last7,
               coalesce(sum(e.net) FILTER (WHERE e.business_date BETWEEN ${day}::date - 14 AND ${day}::date - 8), 0) AS prev7
        FROM outlets o LEFT JOIN sales_entries e ON e.outlet_id = o.id AND e.status = 'posted' AND e.business_date BETWEEN ${day}::date - 14 AND ${day}::date - 1
        WHERE o.status = 'active' GROUP BY o.id, o.name)
      SELECT 'outlet:' || s.outlet_id AS subject_key, ${ws}::date AS period_start, s.outlet_id,
             s.name || ': sales down ' || round((1 - s.last7 / s.prev7) * 100) || '% on the week before' AS title,
             jsonb_build_object('facts', jsonb_build_array(
               jsonb_build_array('Outlet', s.name), jsonb_build_array('Last 7 days', ${money(tx, 's.last7')}),
               jsonb_build_array('7 days before', ${money(tx, 's.prev7')}), jsonb_build_array('Drop', round((1 - s.last7 / s.prev7) * 100, 1) || '%'),
               jsonb_build_array('Daily average now / before', ${money(tx, 's.last7 / 7')} || ' / ' || ${money(tx, 's.prev7 / 7')})),
               'links', jsonb_build_array(jsonb_build_object('label', 'Sales', 'href', '/sales'))) AS evidence
      FROM s WHERE s.prev7 > 0 AND s.last7 < s.prev7 * (1 - ${x}::numeric / 100)`;

    case 'count_difference': return tx`
      WITH c AS (
        SELECT m.id, m.number, m.to_type, m.to_id, sum(abs(cl.counted_qty - cl.expected_qty) * cl.unit_cost) AS diff,
               sum((cl.counted_qty - cl.expected_qty) * cl.unit_cost) AS net, count(*) FILTER (WHERE cl.counted_qty <> cl.expected_qty) AS items
        FROM stock_movements m JOIN stock_count_lines cl ON cl.movement_id = m.id
        WHERE m.movement_type = 'count' AND ${tx.unsafe(IST('m.created_at'))} BETWEEN ${ws} AND ${day} GROUP BY m.id)
      SELECT 'movement:' || c.id AS subject_key, ${ws}::date AS period_start, CASE WHEN c.to_type = 'outlet' THEN c.to_id END AS outlet_id,
             coalesce(o.name, w.name) || ': stock count off by ' || ${money(tx, 'c.diff')} AS title,
             jsonb_build_object('facts', jsonb_build_array(
               jsonb_build_array('Place', coalesce(o.name, w.name)), jsonb_build_array('Count', c.number),
               jsonb_build_array('Items with a difference', c.items::text), jsonb_build_array('Total difference (both ways)', ${money(tx, 'c.diff')}),
               jsonb_build_array('Net (more − less)', ${money(tx, 'c.net')})),
               'links', jsonb_build_array(jsonb_build_object('label', 'Stock count ' || c.number, 'href', '/stock/movements/' || c.id))) AS evidence
      FROM c LEFT JOIN outlets o ON c.to_type = 'outlet' AND o.id = c.to_id LEFT JOIN warehouses w ON c.to_type = 'warehouse' AND w.id = c.to_id
      WHERE c.diff > ${x}::numeric`;

    // With a lock date (tenants.lock_date) a late entry is one dated on or before it but made after it (the period was
    // already over when it was entered). Without one, the day limit applies.
    case 'backdated_entry': return tx`
      WITH lk AS (SELECT lock_date AS d FROM tenants WHERE id = current_tenant_id())
      SELECT 'sales_entry:' || e.id AS subject_key, ${ws}::date AS period_start, e.outlet_id,
             o.name || ': ' || e.number || ' entered ' || (${tx.unsafe(IST('e.created_at'))} - e.business_date) || ' days late' AS title,
             jsonb_build_object('facts', jsonb_build_array(
               jsonb_build_array('Outlet', o.name), jsonb_build_array('Entry', e.number),
               jsonb_build_array('Sales date', to_char(e.business_date, 'YYYY-MM-DD')),
               jsonb_build_array('Entered on', to_char(e.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI')),
               jsonb_build_array('Days late', (${tx.unsafe(IST('e.created_at'))} - e.business_date)::text),
               jsonb_build_array('Amount', ${money(tx, 'e.net')}), jsonb_build_array('Entered by', coalesce(u.full_name, 'POS')),
               jsonb_build_array('Rule', CASE WHEN lk.d IS NULL THEN 'More than ' || ${x}::int || ' days late' ELSE 'Lock date ' || to_char(lk.d, 'YYYY-MM-DD') END)),
               'links', jsonb_build_array(jsonb_build_object('label', 'Sales entry ' || e.number, 'href', '/sales/' || e.id))) AS evidence
      FROM sales_entries e JOIN outlets o ON o.id = e.outlet_id LEFT JOIN users u ON u.id = e.created_by LEFT JOIN lk ON true
      WHERE ${tx.unsafe(IST('e.created_at'))} BETWEEN ${ws} AND ${day}
        AND CASE WHEN lk.d IS NULL THEN ${tx.unsafe(IST('e.created_at'))} - e.business_date > ${x}::int
                 ELSE e.business_date <= lk.d AND ${tx.unsafe(IST('e.created_at'))} > lk.d END`;

    case 'many_reversals': return tx`
      WITH r AS (
        SELECT status_by AS user_id, 'sale' AS kind FROM sales_entries
        WHERE status = 'reversed' AND status_by IS NOT NULL AND ${tx.unsafe(IST('status_at'))} BETWEEN ${ws} AND ${day}
        UNION ALL
        SELECT created_by, 'stock' FROM stock_movements
        WHERE movement_type = 'reversal' AND created_by IS NOT NULL AND ${tx.unsafe(IST('created_at'))} BETWEEN ${ws} AND ${day}),
      g AS (SELECT user_id, count(*) AS n, count(*) FILTER (WHERE kind = 'sale') AS sales, count(*) FILTER (WHERE kind = 'stock') AS stock FROM r GROUP BY user_id)
      SELECT 'user:' || g.user_id AS subject_key, ${ws}::date AS period_start, NULL::uuid AS outlet_id,
             u.full_name || ': ' || g.n || ' entries reversed this week' AS title,
             jsonb_build_object('facts', jsonb_build_array(
               jsonb_build_array('Person', u.full_name), jsonb_build_array('Sales entries reversed', g.sales::text),
               jsonb_build_array('Stock entries reversed', g.stock::text), jsonb_build_array('Period', ${`${ws} to ${day}`}::text)),
               'links', jsonb_build_array(jsonb_build_object('label', 'Stock entries', 'href', '/stock/movements?type=reversal'),
                                          jsonb_build_object('label', 'Audit trail', 'href', '/audit'))) AS evidence
      FROM g JOIN users u ON u.id = g.user_id WHERE g.n >= ${x}::numeric`;

    case 'short_receipts': return tx`
      WITH f AS (
        SELECT f.id, f.number, f.warehouse_id, f.received_at,
               sum(greatest(l.dispatched_qty - l.received_qty, 0) * l.factor) AS short_qty, sum(l.damaged_qty * l.factor) AS damaged_qty
        FROM franchise_orders f JOIN franchise_order_lines l ON l.order_id = f.id
        WHERE f.status = 'received' AND ${tx.unsafe(IST('f.received_at'))} BETWEEN ${day}::date - 29 AND ${day}
        GROUP BY f.id HAVING bool_or(l.received_qty < l.dispatched_qty OR l.damaged_qty > 0)),
      g AS (SELECT warehouse_id, count(*) AS n, string_agg(number, ', ' ORDER BY received_at) AS numbers,
                   (array_agg(jsonb_build_object('label', 'Order ' || number, 'href', '/orders/' || id) ORDER BY received_at DESC))[1:5] AS links
            FROM f GROUP BY warehouse_id)
      SELECT 'warehouse:' || g.warehouse_id AS subject_key, ${ws}::date AS period_start, NULL::uuid AS outlet_id,
             w.name || ': ' || g.n || ' deliveries short or damaged in 30 days' AS title,
             jsonb_build_object('facts', jsonb_build_array(
               jsonb_build_array('Warehouse', w.name), jsonb_build_array('Orders with a problem', g.n::text),
               jsonb_build_array('Orders', left(g.numbers, 300)), jsonb_build_array('Days checked', (${day}::date - 29) || ' to ' || ${day})),
               'links', to_jsonb(g.links)) AS evidence
      FROM g JOIN warehouses w ON w.id = g.warehouse_id WHERE g.n >= ${x}::numeric`;

    case 'bounced_payment': return tx`
      WITH b AS (
        SELECT p.outlet_id, count(*) AS n, sum(p.amount) AS amount, string_agg(p.number, ', ' ORDER BY p.status_at) AS numbers,
               (array_agg(jsonb_build_object('label', 'Payment ' || p.number, 'href', '/dues/payments/' || p.id) ORDER BY p.status_at DESC))[1:5] AS links
        FROM franchise_payments p WHERE p.status = 'bounced' AND ${tx.unsafe(IST('p.status_at'))} BETWEEN ${ws} AND ${day} GROUP BY p.outlet_id)
      SELECT 'outlet:' || b.outlet_id AS subject_key, ${ws}::date AS period_start, b.outlet_id,
             o.name || ': ' || b.n || ' payment' || CASE WHEN b.n = 1 THEN '' ELSE 's' END || ' bounced (' || ${money(tx, 'b.amount')} || ')' AS title,
             jsonb_build_object('facts', jsonb_build_array(
               jsonb_build_array('Outlet', o.name), jsonb_build_array('Bounced payments', b.numbers), jsonb_build_array('Amount', ${money(tx, 'b.amount')})),
               'links', to_jsonb(b.links)) AS evidence
      FROM b JOIN outlets o ON o.id = b.outlet_id WHERE b.n >= greatest(${x}::numeric, 1)`;

    case 'cash_share': return tx`
      WITH s AS (
        SELECT e.outlet_id,
               sum(e.cash) FILTER (WHERE e.business_date BETWEEN ${ws} AND ${day}) AS cash_now, sum(e.net) FILTER (WHERE e.business_date BETWEEN ${ws} AND ${day}) AS net_now,
               sum(e.cash) FILTER (WHERE e.business_date < ${ws}) AS cash_before, sum(e.net) FILTER (WHERE e.business_date < ${ws}) AS net_before
        FROM sales_entries e WHERE e.status = 'posted' AND e.business_date BETWEEN ${ws}::date - 28 AND ${day} GROUP BY e.outlet_id)
      SELECT 'outlet:' || s.outlet_id AS subject_key, ${ws}::date AS period_start, s.outlet_id,
             o.name || ': cash ' || round(s.cash_now / s.net_now * 100) || '% of sales (usually ' || round(s.cash_before / s.net_before * 100) || '%)' AS title,
             jsonb_build_object('facts', jsonb_build_array(
               jsonb_build_array('Outlet', o.name), jsonb_build_array('Cash share this week', round(s.cash_now / s.net_now * 100, 1) || '% of ' || ${money(tx, 's.net_now')}),
               jsonb_build_array('Cash share previous 4 weeks', round(s.cash_before / s.net_before * 100, 1) || '% of ' || ${money(tx, 's.net_before')})),
               'links', jsonb_build_array(jsonb_build_object('label', 'Sales', 'href', '/sales'))) AS evidence
      FROM s JOIN outlets o ON o.id = s.outlet_id
      -- ponytail: fixed ₹1,000 minimum so tiny weeks don't swing the share; make it a setting if outlets differ a lot in size
      WHERE s.net_now >= 1000 AND s.net_before >= 1000
        AND (s.cash_now / s.net_now - s.cash_before / s.net_before) * 100 > ${x}::numeric`;

    case 'expense_budget':
      // The expenses module (migration 0011) may not be installed yet: then this rule finds nothing.
      if (!hasExpenses) return null;
      return tx`
      WITH b AS (
        SELECT b.id, b.amount, b.outlet_id, b.warehouse_id, b.location_type, c.name AS category,
               coalesce((SELECT sum(e.amount) FROM expenses e WHERE e.status = 'approved' AND e.category_id = b.category_id AND e.location_type = b.location_type
                         AND e.outlet_id IS NOT DISTINCT FROM b.outlet_id AND e.warehouse_id IS NOT DISTINCT FROM b.warehouse_id
                         AND to_char(e.expense_date, 'YYYY-MM') = b.period), 0) AS spent
        FROM budgets b JOIN expense_categories c ON c.id = b.category_id
        WHERE b.status = 'active' AND b.period = to_char(${day}::date, 'YYYY-MM') AND b.amount > 0)
      SELECT 'budget:' || b.id AS subject_key, date_trunc('month', ${day}::date)::date AS period_start, b.outlet_id,
             coalesce(o.name, w.name, 'Head Office') || ': ' || b.category || ' ' || round((b.spent / b.amount - 1) * 100) || '% over budget' AS title,
             jsonb_build_object('facts', jsonb_build_array(
               jsonb_build_array('Place', coalesce(o.name, w.name, 'Head Office')), jsonb_build_array('Category', b.category),
               jsonb_build_array('Budget this month', ${money(tx, 'b.amount')}), jsonb_build_array('Approved expenses', ${money(tx, 'b.spent')})),
               'links', jsonb_build_array(jsonb_build_object('label', 'Expenses', 'href', '/expenses'))) AS evidence
      FROM b LEFT JOIN outlets o ON o.id = b.outlet_id LEFT JOIN warehouses w ON w.id = b.warehouse_id
      WHERE b.spent > b.amount * (1 + ${x}::numeric / 100)`;
  }
}

export type RunResult = { created: number; high: number; byRule: Record<string, number>; skipped: string[] };

/** Runs every enabled rule for the week that holds `day` (YYYY-MM-DD, IST). Safe to run any number of times. */
export async function runRiskChecks(tx: Tx, day: string): Promise<RunResult> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('day must be YYYY-MM-DD');
  await ensureRules(tx);
  const ws = periodStart(day);
  const rules = await tx<{ code: RuleCode; threshold: string; severity: Severity }[]>`SELECT code, threshold, severity FROM risk_rules WHERE enabled`;
  const [{ ok }] = await tx<{ ok: boolean }[]>`SELECT to_regclass('public.expenses') IS NOT NULL AND to_regclass('public.budgets') IS NOT NULL AS ok`;
  const out: RunResult = { created: 0, high: 0, byRule: {}, skipped: [] };
  for (const r of rules) {
    if (!RISK_RULES.some((d) => d.code === r.code)) continue;
    const q = ruleQuery(tx, r.code, Number(r.threshold), day, ws, ok);
    if (!q) { out.skipped.push(r.code); continue; }
    const rows = await tx<{ id: string; title: string; outlet_id: string | null }[]>`
      INSERT INTO risk_alerts (tenant_id, rule_code, severity, subject_key, period_start, period_end, outlet_id, title, evidence)
      SELECT current_tenant_id(), ${r.code}, ${r.severity}, s.subject_key, s.period_start, greatest(s.period_start, ${day}::date), s.outlet_id, left(s.title, 200), s.evidence
      FROM (${q}) s
      ON CONFLICT (tenant_id, rule_code, subject_key, period_start) DO NOTHING
      RETURNING id, title, outlet_id`;
    out.byRule[r.code] = rows.length;
    out.created += rows.length;
    if (r.severity === 'high' && rows.length) {
      out.high += rows.length;
      // Head Office (everyone with risk.view, and only for outlets in their scope) gets one notification per high alert.
      await tx`INSERT INTO notifications (tenant_id, audience, kind, title, body, link, dedupe_key, outlet_id)
        SELECT current_tenant_id(), 'risk.view', 'risk_alert', left('High risk: ' || a.title, 160), ${ruleLabel(r.code)}, '/risk/alerts/' || a.id, 'risk:' || a.id, a.outlet_id
        FROM risk_alerts a WHERE a.id = ANY(${rows.map((x) => x.id)}::uuid[])
        ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`;
    }
  }
  await updateScores(tx);
  return out;
}

/** Risk score 0–100 per outlet from its open alerts of the last 30 days: high 25, medium 10, low 5. */
export async function updateScores(tx: Tx) {
  await tx`
    INSERT INTO outlet_risk_scores (tenant_id, outlet_id, score, open_alerts, high_alerts, computed_at)
    SELECT current_tenant_id(), o.id,
           least(100, coalesce(sum(CASE a.severity WHEN 'high' THEN 25 WHEN 'medium' THEN 10 ELSE 5 END), 0))::int,
           count(a.id)::int, count(a.id) FILTER (WHERE a.severity = 'high')::int, now()
    FROM outlets o LEFT JOIN risk_alerts a ON a.outlet_id = o.id AND a.status IN ('open','investigating') AND a.created_at > now() - interval '30 days'
    WHERE o.status <> 'closed' GROUP BY o.id
    ON CONFLICT (tenant_id, outlet_id) DO UPDATE SET score = EXCLUDED.score, open_alerts = EXCLUDED.open_alerts,
      high_alerts = EXCLUDED.high_alerts, computed_at = EXCLUDED.computed_at`;
}
