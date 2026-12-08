import type { Metadata } from 'next';
import { Pagination, ResponsiveList, Tabs } from '@/components/list';
import { Badge, PageHeader, fmtDateTime, type Tone } from '@/components/ui';
import { withPlatform } from '@/lib/db';
import { paging, totalOf } from '@/lib/paging';
import { getT } from '@/lib/i18n/server';
import { requirePlatformAdmin } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('platform.tabEvents') };
}

const TONE: Record<string, Tone> = { processed: 'green', ignored: 'gray', failed: 'red', received: 'blue' };

export default async function BillingEventsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const admin = await requirePlatformAdmin();
  const pg = paging(await searchParams, 30);
  const events = await withPlatform(admin.user.id, (tx) => tx`
    SELECT count(*) OVER() AS total_count, e.id, e.provider, e.event_type, e.status, e.error, e.received_at, t.name AS tenant, u.full_name AS actor
    FROM billing_events e LEFT JOIN tenants t ON t.id = e.tenant_id LEFT JOIN users u ON u.id = e.actor_id
    ORDER BY e.received_at DESC, e.id DESC LIMIT ${pg.limit} OFFSET ${pg.offset}`);
  const t = await getT();
  return (
    <>
      <PageHeader title={t('nav:/platform/billing')} icon="wallet" subtitle={t('platform.eventsSub')} />
      <Tabs tabs={[{ href: '/platform/billing', label: t('platform.tabSubs') }, { href: '/platform/billing/events', label: t('platform.tabEvents') }]} active="/platform/billing/events" />
      <ResponsiveList rows={events} empty={t('platform.noEvents')} emptyIcon="list" columns={[
        { label: t('platform.col.event'), primary: true, cell: (e) => e.event_type },
        { label: t('platform.col.business'), cell: (e) => e.tenant ?? '—' },
        { label: t('platform.col.source'), cell: (e) => t.dyn(`platform.evsrc.${e.provider}`, e.provider) + (e.actor ? ` · ${e.actor}` : '') },
        { label: t('platform.col.when'), cell: (e) => fmtDateTime(e.received_at, t.locale) },
        { label: t('platform.col.note'), hideOnMobile: true, cell: (e) => e.error ?? '' },
        { label: t('platform.col.status'), badge: true, cell: (e) => <Badge tone={TONE[e.status]}>{t.dyn(`platform.ev.${e.status}`, e.status)}</Badge> },
      ]} />
      <Pagination path="/platform/billing/events" params={{}} page={pg.page} size={pg.size} total={totalOf(events)} shown={events.length} />
    </>
  );
}
