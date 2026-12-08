import type { Metadata } from 'next';
import Link from 'next/link';
import { ResponsiveList } from '@/components/list';
import { BackLink, PageHeader, fmtDateTime } from '@/components/ui';
import { withPlatform } from '@/lib/db';
import { getT } from '@/lib/i18n/server';
import { requirePlatformAdmin } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('platform.serverErrors') };
}


/** The last 20 unexpected server errors (30 days kept on screen). Only the user id and request id identify anyone. */
export default async function PlatformErrorsPage() {
  const admin = await requirePlatformAdmin();
  const rows = await withPlatform(admin.user.id, (tx) => tx`
    SELECT id, created_at, source, error, route, request_id, user_id FROM error_logs
    WHERE created_at > now() - interval '30 days' ORDER BY created_at DESC LIMIT 20`);
  const t = await getT();
  return (
    <>
      <PageHeader title={t('platform.serverErrors')} icon="alert" back={<BackLink href="/platform">{t('nav:/platform')}</BackLink>}
        subtitle={<>{t('platform.errorsSub')}{' '}
          {t('platform.dbHealthOn')} <Link href="/platform" className="font-semibold text-brand-700 underline">{t('platform.overviewLink')}</Link>.</>} />
      <ResponsiveList rows={rows} empty={t('platform.noErrors')} emptyIcon="check" columns={[
        { label: t('platform.col.when'), primary: true, cell: (r) => fmtDateTime(r.created_at, t.locale) },
        { label: t('platform.col.where'), cell: (r) => <>{t.dyn(`platform.src.${r.source}`, r.source)}{r.route && <span className="block break-all text-sm text-muted">{r.route}</span>}</> },
        { label: t('platform.col.error'), cell: (r) => <span className="break-words">{r.error ?? '—'}</span> },
        { label: t('platform.col.requestId'), cell: (r) => <span className="break-all font-mono text-sm">{r.request_id ?? '—'}</span> },
        { label: t('platform.col.userId'), cell: (r) => <span className="break-all font-mono text-sm">{r.user_id ?? '—'}</span> },
      ]} />
    </>
  );
}
