import type { Metadata } from 'next';
import { createApiKeyAction, revokeApiKeyAction } from '@/app/actions/sales';
import { ApiKeyForm } from '@/components/sales-forms';
import { DecisionForm } from '@/components/purchase-forms';
import { Badge, BackLink, Card, PageHeader, SectionTitle, fmtDateTime } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n/server';
import { outletScope } from '@/lib/scope';
import { requireTenant } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('admin.set.pos') };
}

export default async function ApiKeysPage() {
  const ctx = await requireTenant('settings.manage', 'api_access');
  const d = await withTenant(ctx, async (tx) => ({
    keys: await tx`SELECT k.id, k.name, k.prefix, k.created_at, k.revoked_at, k.last_used_at, u.full_name AS by,
        (SELECT string_agg(o.name, ', ' ORDER BY o.name) FROM outlets o WHERE o.id = ANY(k.outlet_ids)) AS outlets
      FROM api_keys k LEFT JOIN users u ON u.id = k.created_by ORDER BY k.revoked_at NULLS FIRST, k.created_at DESC`,
    outlets: await tx<{ id: string; name: string }[]>`SELECT o.id, o.name FROM outlets o WHERE o.status = 'active' AND ${outletScope(tx, ctx)} ORDER BY o.name`,
  }));
  const t = await getT();
  return (
    <div className="w-full space-y-4">
      <PageHeader back={<BackLink href="/settings">{t('admin.api.settings')}</BackLink>} title={t('admin.set.pos')} icon="monitor" subtitle={t('admin.api.subtitle')} />
      <Card><SectionTitle>{t('admin.api.newKey')}</SectionTitle><ApiKeyForm action={createApiKeyAction} outlets={d.outlets} /></Card>
      <section>
        <SectionTitle>{t('admin.api.keys')}</SectionTitle>
        {!d.keys.length ? <Card><p className="text-muted">{t('admin.api.noKeys')}</p></Card> : (
          <Card className="p-0 sm:p-0"><ul className="divide-y divide-line">
            {d.keys.map((k) => (
              <li key={k.id} className="space-y-2 px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{k.name} <code className="text-sm font-normal text-muted">{k.prefix}_…</code></span>
                  {k.revoked_at ? <Badge tone="gray">{t('admin.api.revoked')}</Badge> : <Badge tone="green">{t('admin.status.active')}</Badge>}
                </div>
                <p className="text-sm text-muted [overflow-wrap:anywhere]">{k.outlets ?? t('admin.api.allOutlets')} · {t('admin.api.made', { when: fmtDateTime(k.created_at, t.locale), name: k.by ?? '—' })} · {k.last_used_at ? t('admin.api.lastUsed', { when: fmtDateTime(k.last_used_at, t.locale) }) : t('admin.api.neverUsed')}</p>
                {!k.revoked_at && <DecisionForm action={revokeApiKeyAction} hidden={{ id: k.id }} notePlaceholder={t('admin.api.note')}
                  decisions={[{ value: 'revoke', label: t('admin.api.revoke'), variant: 'danger', confirm: t('admin.api.revokeConfirm') }]} />}
              </li>
            ))}
          </ul></Card>
        )}
      </section>
      <Card>
        <SectionTitle>{t('admin.api.dev')}</SectionTitle>
        <pre className="scroll-x rounded-xl bg-stone-50 p-3 text-xs">{`POST /api/v1/sales
Authorization: Bearer isk_…
Content-Type: application/json

{ "outlet": "OUT-001", "date": "2026-12-06", "bill": "B-1042",
  "items": [{ "sku": "FIN-0001", "qty": 2, "rate": 40 }],
  "discount": 0, "payments": { "cash": 0, "upi": 80, "card": 0, "other": 0 } }`}</pre>
        <p className="mt-2 text-sm text-muted">{t('admin.api.devNote')}</p>
      </Card>
    </div>
  );
}
