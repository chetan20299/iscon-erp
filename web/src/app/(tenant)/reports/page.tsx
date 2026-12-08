import type { Metadata } from 'next';
import Link from 'next/link';
import { Icon } from '@/components/icon';
import { Badge, PageHeader, SectionTitle } from '@/components/ui';
import { getT } from '@/lib/i18n/server';
import { can } from '@/lib/permissions';
import { hasFeature } from '@/lib/plans';
import { GROUPS, REPORTS, isHeadOffice, reportAccess } from '@/lib/reports';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('finance.rep.title') };
}

type CardItem = { href: string; title: string; desc: string; locked?: boolean; advanced?: boolean };

export default async function ReportsPage() {
  const ctx = await requireTenant('reports.view', 'reports_basic');
  const p = ctx.permissions, features = ctx.subscription?.features;
  const t = await getT();
  const r = (s: string) => t.dyn(`finance.r.${s}`, s);
  const groups = new Map<string, CardItem[]>(GROUPS.map((g) => [g, []]));
  for (const [name, def] of Object.entries(REPORTS)) {
    const a = reportAccess(ctx, name);
    if (!a.ok && a.reason !== 'plan') continue; // not allowed for this person: not listed
    groups.get(def.group)!.push({ href: a.ok ? `/reports/${name}` : `/upgrade?feature=${a.feature}`, title: r(def.title), desc: r(def.desc), locked: !a.ok, advanced: def.advanced });
  }
  // Built by other Phase 7 modules; they enforce their own permission and plan checks.
  if (isHeadOffice(ctx) && can(p, 'reports.pnl')) groups.get('Finance')!.unshift({ href: '/reports/pnl', title: t('finance.rep.pnlTitle'), desc: t('finance.rep.pnlDesc'), advanced: true });
  if (isHeadOffice(ctx) && can(p, 'risk.view')) {
    const ok = hasFeature(features, 'fraud_detection');
    groups.get('Finance')!.push({ href: ok ? '/risk' : '/upgrade?feature=fraud_detection', title: t('finance.rep.riskTitle'), desc: t('finance.rep.riskDesc'), locked: !ok });
  }
  return (
    <>
      <PageHeader title={t('finance.rep.title')} icon="chart" subtitle={t('finance.rep.subtitle')} />
      <div className="space-y-6">
        {[...groups].filter(([, items]) => items.length).map(([g, items]) => (
          <section key={g} aria-labelledby={`g-${g}`}>
            <SectionTitle id={`g-${g}`}>{r(g)}</SectionTitle>
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {items.map((c) => (
                <li key={c.href + c.title}>
                  <Link href={c.href} className="flex h-full items-start gap-3 rounded-2xl border border-line bg-white p-4 shadow-card transition hover:-translate-y-0.5 hover:border-brand-300 hover:shadow-lift active:scale-[0.98]">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700"><Icon name="chart" className="h-5 w-5" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="min-w-[10rem] flex-1 font-display font-bold text-brand-800 [overflow-wrap:anywhere]">{c.title}</span>
                        {c.locked ? <Badge tone="amber">{t('finance.rep.upgrade')}</Badge> : c.advanced ? <Badge tone="blue">{t('finance.rep.detailed')}</Badge> : null}
                      </span>
                      <span className="mt-0.5 block text-sm text-muted">{c.desc}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}
