import type { Metadata } from 'next';
import { Badge, Card, EmptyState, PageHeader, fmtDate, inr } from '@/components/ui';
import { InfiniteList, MoreRows, type MorePage } from '@/components/infinite';
import { FilterBar } from '@/components/list';
import { withPlatform, type Tx } from '@/lib/db';
import { LIST_SIZE, afterOf, countLabel, keyset, totalOf } from '@/lib/paging';
import type { T } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';
import { allowReadOnly, requirePlatformAdmin } from '@/lib/session';
import { ChangePlanForm, TenantStatusForm } from './forms';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('platform.customers') };
}

type SP = Record<string, string | undefined>;
type Option = { value: string; label: string };
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows come straight from SQL
type Row = Record<string, any>;

const subTone = (s: string | null) => (s === 'active' ? 'green' : s === 'trialing' ? 'blue' : s ? 'amber' : 'gray');

/** One page of customers, newest first (LIMIT LIST_SIZE + 1, after the `after` cursor), and the plan choices. */
async function load(tx: Tx, sp: SP) {
  const q = (sp.q ?? '').trim();
  const like = `%${q}%`;
  const after = afterOf(sp);
  const tenants = await tx`
      SELECT count(*) OVER() AS total_count, t.id, t.name, t.contact_email, t.contact_phone, t.city, t.status, t.status_reason, t.created_at,
             s.status AS sub_status, s.price, s.billing_cycle, s.trial_ends_at, s.current_period_end, p.name AS plan,
             (SELECT count(*) FROM memberships m WHERE m.tenant_id = t.id AND m.status = 'active')::int AS users,
             (SELECT count(*) FROM brands b WHERE b.tenant_id = t.id)::int AS brands
      FROM tenants t
      LEFT JOIN LATERAL (SELECT * FROM subscriptions WHERE tenant_id = t.id ORDER BY (status IN ('trialing','active','past_due','grace','suspended')) DESC, created_at DESC LIMIT 1) s ON true
      LEFT JOIN subscription_plans p ON p.id = s.plan_id
      WHERE (${q}::text = '' OR t.name ILIKE ${like} OR t.contact_email ILIKE ${like})
        AND (${after}::uuid IS NULL OR (t.created_at, t.id) < (SELECT x.created_at, x.id FROM tenants x WHERE x.id = ${after}))
      ORDER BY t.created_at DESC, t.id DESC LIMIT ${LIST_SIZE + 1}`;
  const plans = await tx`SELECT id, name FROM subscription_plans WHERE is_active ORDER BY sort_order`;
  return { tenants, plans: plans.map((p) => ({ value: p.id as string, label: p.name as string })) };
}

/** An expandable customer card with the plan and status forms inside. */
function card(t: Row, plans: Option[], tr: T) {
  return (
    <li key={t.id} data-row={t.id}>
      <Card>
        <details>
          <summary className="flex cursor-pointer list-none flex-wrap items-start justify-between gap-2">
            <div className="min-w-[10rem] flex-1">
              <p className="text-lg font-semibold [overflow-wrap:anywhere]">{t.name}</p>
              <p className="text-sm text-muted [overflow-wrap:anywhere]">{t.contact_email}{t.city ? ` · ${t.city}` : ''} · {tr('platform.joined', { date: fmtDate(t.created_at, tr.locale) })}</p>
              <p className="text-sm text-muted">{t.brands === 1 ? tr('platform.usersBrandsOne', { users: t.users }) : tr('platform.usersBrands', { users: t.users, brands: t.brands })}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {t.status !== 'active' && <Badge tone="red">{tr('platform.suspended')}</Badge>}
              <Badge tone={subTone(t.sub_status)}>{t.plan ?? tr('platform.noPlan')} · {t.sub_status ? tr.dyn(`platform.st.${t.sub_status}`, t.sub_status) : '—'}</Badge>
            </div>
          </summary>
          <div className="mt-4 grid gap-4 border-t border-line pt-4 lg:grid-cols-2">
            <div>
              <h3 className="mb-2 font-semibold">{tr('platform.subscription')}</h3>
              <p className="mb-3 text-sm text-muted">
                {t.sub_status === 'trialing' ? tr('platform.trialEnds', { date: fmtDate(t.trial_ends_at, tr.locale) }) : tr('platform.periodEnds', { date: fmtDate(t.current_period_end, tr.locale) })}
                {t.price != null && ` · ${tr(t.billing_cycle === 'yearly' ? 'platform.perYear' : 'platform.perMonth', { amount: inr(t.price) })}`}
              </p>
              <ChangePlanForm tenantId={t.id} plans={plans} />
            </div>
            <div>
              <h3 className="mb-2 font-semibold">{tr('platform.accountStatus')}</h3>
              {t.status_reason && <p className="mb-3 text-sm text-muted [overflow-wrap:anywhere]">{tr('platform.reasonIs', { reason: t.status_reason })}</p>}
              <TenantStatusForm tenantId={t.id} status={t.status} />
            </div>
          </div>
        </details>
      </Card>
    </li>
  );
}

/** Infinite scroll: the next customers with the same search. */
async function more(sp: SP, after: string): Promise<MorePage> {
  'use server';
  allowReadOnly();
  const admin = await requirePlatformAdmin();
  const { tenants, plans } = await withPlatform(admin.user.id, (tx) => load(tx, { ...sp, after }));
  const { rows, next } = keyset(tenants);
  const tr = await getT();
  return { next, items: rows.map((t) => ({ id: String(t.id), m: card(t, plans, tr), d: null })) };
}

export default async function TenantsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const admin = await requirePlatformAdmin();
  const sp = { ...await searchParams };
  const q = (sp.q ?? '').trim();
  const { tenants, plans } = await withPlatform(admin.user.id, (tx) => load(tx, sp));
  const { rows, next } = keyset(tenants);
  const ids = rows.map((t) => String(t.id));
  const tr = await getT();

  return (
    <>
      <PageHeader title={tr('platform.customers')} subtitle={tr('platform.customersSub')} icon="building" />
      <FilterBar q={q} placeholder={tr('platform.searchNameEmail')} />
      {rows.length === 0 ? <EmptyState title={tr('platform.noCustomers')} icon="building" /> : (
        <InfiniteList key={`${ids[0]}:${next}`} ids={ids} next={next} noun={tr('platform.customersNoun')} total={countLabel(totalOf(tenants))} load={more.bind(null, sp)}>
          <ul className="space-y-3">
            {rows.map((t) => card(t, plans, tr))}
            <MoreRows kind="m" />
          </ul>
        </InfiniteList>
      )}
    </>
  );
}
