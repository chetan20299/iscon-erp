import type { Metadata } from 'next';
import Link from 'next/link';
import { runRiskChecksAction } from '@/app/actions/risk';
import { ConfirmButton } from '@/components/expense-forms';
import { FilterBar, ResponsiveList } from '@/components/list';
import { PostedToast } from '@/components/stock-forms';
import { Badge, Card, LinkButton, PageHeader, SectionTitle, StatTile, cx, fmtDate, fmtDateTime } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n/server';
import { can } from '@/lib/permissions';
import { SEVERITY_TONE, STATUS_LABEL, STATUS_TONE, ruleLabel } from '@/lib/risk';
import { outletScope } from '@/lib/scope';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('finance.risk.title') };
}

const STATUSES = ['active', 'open', 'investigating', 'resolved', 'dismissed', 'all'];
const SEVERITIES = ['high', 'medium', 'low'];
type Row = { id: string; title: string; rule_code: string; severity: 'high' | 'medium' | 'low'; status: keyof typeof STATUS_TONE; outlet: string | null; created_at: Date };

export default async function RiskPage({ searchParams }: { searchParams: Promise<{ status?: string; severity?: string; outlet?: string; q?: string; ran?: string }> }) {
  const ctx = await requireTenant('risk.view', 'fraud_detection');
  const sp = await searchParams;
  const status = STATUSES.includes(sp.status ?? '') ? sp.status! : 'active';
  const severity = SEVERITIES.includes(sp.severity ?? '') ? sp.severity! : '';
  const q = (sp.q ?? '').trim().slice(0, 60);
  const d = await withTenant(ctx, async (tx) => {
    const outlets = await tx<{ id: string; name: string }[]>`SELECT o.id, o.name FROM outlets o WHERE o.status <> 'closed' AND ${outletScope(tx, ctx)} ORDER BY o.name`;
    const outlet = outlets.some((o) => o.id === sp.outlet) ? sp.outlet! : '';
    // Alerts without an outlet (a person, a warehouse, a Head Office budget) are visible to every risk viewer.
    const visible = tx`(a.outlet_id IS NULL OR a.outlet_id = ANY(${outlets.map((o) => o.id)}::uuid[]))`;
    const [t] = await tx<{ open: number; high: number; investigations: number }[]>`
      SELECT count(*) FILTER (WHERE a.status IN ('open','investigating'))::int AS open,
             count(*) FILTER (WHERE a.status IN ('open','investigating') AND a.severity = 'high')::int AS high,
             (SELECT count(*) FROM investigations v WHERE v.status = 'open'
                AND (v.outlet_id IS NULL OR v.outlet_id = ANY(${outlets.map((o) => o.id)}::uuid[])))::int AS investigations
      FROM risk_alerts a WHERE ${visible}`;
    const ranking = await tx<{ id: string; name: string; score: number; open_alerts: number; high_alerts: number; computed_at: Date }[]>`
      SELECT o.id, o.name, s.score, s.open_alerts, s.high_alerts, s.computed_at FROM outlet_risk_scores s JOIN outlets o ON o.id = s.outlet_id
      WHERE o.id = ANY(${outlets.map((o) => o.id)}::uuid[]) AND s.score > 0 ORDER BY s.score DESC, o.name LIMIT 10`;
    const rows = await tx<Row[]>`
      SELECT a.id, a.title, a.rule_code, a.severity, a.status, o.name AS outlet, a.created_at
      FROM risk_alerts a LEFT JOIN outlets o ON o.id = a.outlet_id
      WHERE ${visible}
        AND ${status === 'active' ? tx`a.status IN ('open','investigating')` : status === 'all' ? tx`TRUE` : tx`a.status = ${status}`}
        AND ${severity ? tx`a.severity = ${severity}` : tx`TRUE`}
        AND ${outlet ? tx`a.outlet_id = ${outlet}` : tx`TRUE`}
        AND ${q ? tx`a.title ILIKE ${'%' + q.replace(/[%_\\]/g, '\\$&') + '%'}` : tx`TRUE`}
      ORDER BY CASE a.severity WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, a.created_at DESC LIMIT 100`;
    const investigations = await tx<{ id: string; number: string; title: string; created_at: Date; notes: number }[]>`
      SELECT v.id, v.number, v.title, v.created_at, (SELECT count(*) FROM investigation_notes n WHERE n.investigation_id = v.id)::int AS notes
      FROM investigations v WHERE v.status = 'open' AND (v.outlet_id IS NULL OR v.outlet_id = ANY(${outlets.map((o) => o.id)}::uuid[]))
      ORDER BY v.created_at DESC LIMIT 20`;
    const [last] = await tx<{ at: Date | null }[]>`SELECT max(computed_at) AS at FROM outlet_risk_scores`;
    return { outlets, outlet, t, ranking, rows, investigations, last: last.at };
  });
  const investigate = can(ctx.permissions, 'risk.investigate');
  const headOffice = !ctx.scope.outletIds.length && ctx.role.code !== 'franchise_owner';
  const highRisk = d.ranking.filter((r) => r.score >= 50).length;
  const tr = await getT();
  const rule = (c: string) => tr.dyn(`finance.rule.${c}`, ruleLabel(c));
  const sev = (s: string) => <Badge tone={SEVERITY_TONE[s as Row['severity']]}>{tr.dyn(`finance.risk.sev.${s}`, s)}</Badge>;
  const stat = (s: Row['status']) => <Badge tone={STATUS_TONE[s]}>{tr.dyn(`finance.risk.status.${s}`, STATUS_LABEL[s])}</Badge>;
  const ran = Number(sp.ran);
  return (
    <>
      {sp.ran !== undefined && <PostedToast text={ran ? (ran === 1 ? tr('finance.risk.ranOne') : tr('finance.risk.ran', { count: ran })) : tr('finance.risk.ranNone')} />}
      <PageHeader title={tr('finance.risk.title')} icon="alert"
        subtitle={<>{tr('finance.risk.subtitle')} {d.last ? tr('finance.risk.lastChecked', { when: fmtDateTime(d.last, tr.locale) }) : tr('finance.risk.notChecked')}</>}
        action={investigate && <>
          {headOffice && <LinkButton href="/risk/rules" variant="secondary" icon="settings">{tr('finance.risk.rules')}</LinkButton>}
          <ConfirmButton action={runRiskChecksAction} hidden={{}} label={tr('finance.risk.runNow')} confirm={tr('finance.risk.runConfirm')} />
        </>} />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={tr('finance.risk.openAlerts')} value={d.t.open} icon="alert" tone={d.t.open ? 'red' : 'green'} href="/risk" />
        <StatTile label={tr('finance.risk.highSeverity')} value={d.t.high} icon="alert" tone={d.t.high ? 'red' : 'green'} href="/risk?severity=high" />
        <StatTile label={tr('finance.risk.highRiskOutlets')} value={highRisk} icon="store" tone={highRisk ? 'saffron' : 'green'} hint={tr('finance.risk.score50')} />
        <StatTile label={tr('finance.risk.openInvestigations')} value={d.t.investigations} icon="search" tone={d.t.investigations ? 'saffron' : 'green'} href="#investigations" />
      </div>

      <section className="mb-8" aria-labelledby="rank">
        <SectionTitle id="rank">{tr('finance.risk.ranking')}</SectionTitle>
        {d.ranking.length === 0 ? <Card><p className="text-muted">{tr('finance.risk.noOutletAlerts')}</p></Card> : (
          <Card className="p-0 sm:p-0">
            <ol className="divide-y divide-line">
              {d.ranking.map((r, i) => (
                <li key={r.id}>
                  <Link href={`/risk?outlet=${r.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 transition hover:bg-saffron-50/50">
                    <span className="w-6 shrink-0 font-display font-bold text-muted">{i + 1}.</span>
                    <span className="min-w-[10rem] flex-1 font-semibold">{r.name}</span>
                    <span className="text-sm text-muted">{tr('finance.risk.openCount', { count: r.open_alerts })}{r.high_alerts ? ` · ${tr('finance.risk.highCount', { count: r.high_alerts })}` : ''}</span>
                    <Badge tone={r.score >= 50 ? 'red' : r.score >= 20 ? 'amber' : 'blue'}>{tr('finance.risk.score', { score: r.score })}</Badge>
                  </Link>
                </li>
              ))}
            </ol>
          </Card>
        )}
        <p className="mt-2 text-sm text-muted">{tr('finance.risk.scoreNote')}</p>
      </section>

      <SectionTitle>{tr('finance.risk.alerts')}</SectionTitle>
      <FilterBar q={q} placeholder={tr('finance.risk.search')} selects={[
        { name: 'status', label: tr('common.status'), value: status, options: [{ value: 'active', label: tr('finance.risk.activeFilter') },
          ...['open', 'investigating', 'resolved', 'dismissed'].map((s) => ({ value: s, label: tr.dyn(`finance.risk.status.${s}`, STATUS_LABEL[s]) })), { value: 'all', label: tr('common.all') }] },
        { name: 'severity', label: tr('finance.risk.severity'), value: severity, options: [{ value: '', label: tr('finance.risk.anySeverity') }, ...SEVERITIES.map((s) => ({ value: s, label: tr.dyn(`finance.risk.sev.${s}`, s[0].toUpperCase() + s.slice(1)) }))] },
        { name: 'outlet', label: tr('finance.rep.outlet'), value: d.outlet, options: [{ value: '', label: tr('finance.risk.allOutlets') }, ...d.outlets.map((o) => ({ value: o.id, label: o.name }))] },
      ]} />
      <ResponsiveList rows={d.rows} emptyIcon="check" empty={tr('finance.risk.empty')}
        href={(r) => `/risk/alerts/${r.id}`}
        mobileRow={(r) => ({ title: r.title, sub: `${rule(r.rule_code)} · ${fmtDate(r.created_at, tr.locale)}`,
          badge: <span className="flex flex-wrap gap-1">{sev(r.severity)}{stat(r.status)}</span> })}
        columns={[
          { label: tr('finance.risk.col.alert'), primary: true, cell: (r) => <span className="font-semibold">{r.title}</span> },
          { label: tr('finance.risk.col.rule'), cell: (r) => rule(r.rule_code) },
          { label: tr('finance.rep.outlet'), cell: (r) => r.outlet ?? '—' },
          { label: tr('finance.risk.col.raised'), cell: (r) => fmtDate(r.created_at, tr.locale) },
          { label: tr('finance.risk.severity'), cell: (r) => sev(r.severity) },
          { label: tr('common.status'), badge: true, cell: (r) => stat(r.status) },
        ]} />
      {d.rows.length === 100 && <p className="mt-2 text-sm text-muted">{tr('finance.risk.first100')}</p>}

      <section className="mt-8" aria-labelledby="investigations">
        <SectionTitle id="investigations">{tr('finance.risk.openInvestigations')}</SectionTitle>
        {d.investigations.length === 0 ? <Card><p className="text-muted">{tr('finance.risk.noInvestigations')}</p></Card> : (
          <Card className="p-0 sm:p-0">
            <ul className="divide-y divide-line">
              {d.investigations.map((v) => (
                <li key={v.id}>
                  <Link href={`/risk/investigations/${v.id}`} className={cx('flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 transition hover:bg-saffron-50/50')}>
                    <span className="font-mono text-sm text-muted">{v.number}</span>
                    <span className="min-w-[10rem] flex-1 font-semibold">{v.title}</span>
                    <span className="text-sm text-muted">{v.notes === 1 ? tr('finance.risk.notesOne') : tr('finance.risk.notes', { count: v.notes })} · {fmtDate(v.created_at, tr.locale)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </section>
    </>
  );
}
