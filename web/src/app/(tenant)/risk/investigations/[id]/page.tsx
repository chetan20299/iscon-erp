import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { addInvestigationNoteAction, uploadInvestigationFileAction } from '@/app/actions/risk';
import { DecisionForm } from '@/components/purchase-forms';
import { Documents } from '@/components/uploads';
import { Alert, Badge, BackLink, Card, PageHeader, SectionTitle, fmtDateTime } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { listDocuments } from '@/lib/documents';
import { getT } from '@/lib/i18n/server';
import { can } from '@/lib/permissions';
import { SEVERITY_TONE, STATUS_LABEL, STATUS_TONE } from '@/lib/risk';
import { outletScope } from '@/lib/scope';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('finance.risk.investigation') };
}

export default async function InvestigationPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireTenant('risk.view', 'fraud_detection');
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const d = await withTenant(ctx, async (tx) => {
    const [v] = await tx`
      SELECT v.*, o.name AS outlet, ou.full_name AS opened_name, cu.full_name AS closed_name
      FROM investigations v LEFT JOIN outlets o ON o.id = v.outlet_id LEFT JOIN users ou ON ou.id = v.opened_by LEFT JOIN users cu ON cu.id = v.closed_by
      WHERE v.id = ${id} AND (v.outlet_id IS NULL OR EXISTS (SELECT 1 FROM outlets o WHERE o.id = v.outlet_id AND ${outletScope(tx, ctx)}))`;
    if (!v) return null;
    const notes = await tx<{ id: string; note: string; created_at: Date; by: string | null }[]>`
      SELECT n.id, n.note, n.created_at, u.full_name AS by FROM investigation_notes n LEFT JOIN users u ON u.id = n.created_by
      WHERE n.investigation_id = ${id} ORDER BY n.created_at DESC`;
    const alerts = await tx<{ id: string; title: string; severity: 'high'; status: 'open' }[]>`
      SELECT id, title, severity, status FROM risk_alerts WHERE investigation_id = ${id} ORDER BY created_at`;
    return { v, notes, alerts, docs: await listDocuments(tx, 'investigation', id) };
  });
  if (!d) notFound();
  const { v } = d;
  const open = v.status === 'open';
  const act = can(ctx.permissions, 'risk.investigate');
  const t = await getT();
  return (
    <div className="w-full space-y-4">
      <PageHeader back={<BackLink href="/risk">{t('finance.risk.title')}</BackLink>} title={v.title} icon="search"
        subtitle={t('finance.risk.invSub', { number: v.number, outlet: v.outlet ? ` · ${v.outlet}` : '', when: fmtDateTime(v.created_at, t.locale), name: v.opened_name ?? t('common.system') })}
        action={<Badge tone={open ? 'amber' : 'green'}>{open ? t('finance.risk.status.open') : t('common.closed')}</Badge>} />
      {!open && <Alert tone="green" title={t('common.closed')}>{v.outcome} · {v.closed_name} · {fmtDateTime(v.closed_at, t.locale)}</Alert>}

      <Card>
        <SectionTitle>{t('finance.risk.alerts')}</SectionTitle>
        <ul className="divide-y divide-line">
          {d.alerts.map((a) => (
            <li key={a.id}>
              <Link href={`/risk/alerts/${a.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 hover:text-brand-700">
                <span className="min-w-[10rem] flex-1 font-semibold">{a.title}</span>
                <Badge tone={SEVERITY_TONE[a.severity]}>{t.dyn(`finance.risk.sev.${a.severity}`, a.severity)}</Badge><Badge tone={STATUS_TONE[a.status]}>{t.dyn(`finance.risk.status.${a.status}`, STATUS_LABEL[a.status])}</Badge>
              </Link>
            </li>
          ))}
        </ul>
      </Card>

      {open && act && (
        <Card>
          <SectionTitle>{t('finance.risk.addNoteTitle')}</SectionTitle>
          <DecisionForm action={addInvestigationNoteAction} hidden={{ id: v.id }} notePlaceholder={t('finance.risk.checkedFound')}
            decisions={[
              { value: 'note', label: t('finance.risk.addNote'), noteRequired: true },
              { value: 'close', label: t('finance.risk.closeInvestigation'), variant: 'secondary', noteRequired: true,
                confirm: t('finance.risk.closeConfirm') },
            ]} />
        </Card>
      )}

      <section aria-labelledby="tl">
        <SectionTitle id="tl">{t('finance.risk.notesTitle')}</SectionTitle>
        {d.notes.length === 0 ? <Card><p className="text-muted">{t('finance.risk.noNotes')}</p></Card> : (
          <ol className="relative space-y-3 border-l-2 border-brand-100 pl-4">
            {d.notes.map((n) => (
              <li key={n.id}>
                <Card>
                  <p className="whitespace-pre-line [overflow-wrap:anywhere]">{n.note}</p>
                  <p className="mt-1 text-sm text-muted">{n.by ?? t('common.system')} · {fmtDateTime(n.created_at, t.locale)}</p>
                </Card>
              </li>
            ))}
          </ol>
        )}
      </section>

      <Card>
        <SectionTitle>{t('finance.risk.files')}</SectionTitle>
        <Documents action={uploadInvestigationFileAction.bind(null, v.id)} docs={d.docs} canUpload={open && act}
          labels={['Photo', 'CCTV still', 'Bill / receipt', 'Statement', 'Other']} />
      </Card>
    </div>
  );
}
