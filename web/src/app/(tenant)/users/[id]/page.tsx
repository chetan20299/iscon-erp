import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { setMemberStatusAction } from '@/app/actions/team';
import { SubmitButton } from '@/components/client';
import { Alert, Badge, Card, PageHeader, fmtDateTime } from '@/components/ui';
import { withTenant } from '@/lib/db';
import { getT, translateMessage } from '@/lib/i18n/server';
import { can } from '@/lib/permissions';
import { requireTenant } from '@/lib/session';
import { ResetPasswordForm, RoleForm, ScopeForm } from '../forms';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('admin.user.metaTitle') };
}

export default async function UserDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }>;
}) {
  const ctx = await requireTenant('users.view');
  const { id } = await params;
  const { error } = await searchParams;
  if (!z.uuid().safeParse(id).success) notFound();

  const data = await withTenant(ctx, async (tx) => {
    const [m] = await tx`
      SELECT m.id, m.status, m.role_id, m.outlet_ids, m.warehouse_ids, r.code AS role_code, m.created_at, m.disabled_at, u.id AS user_id, u.full_name, u.email, u.phone,
             u.last_login_at, r.name AS role, cb.full_name AS created_by, db.full_name AS disabled_by
      FROM memberships m JOIN users u ON u.id = m.user_id JOIN roles r ON r.id = m.role_id
      LEFT JOIN users cb ON cb.id = m.created_by LEFT JOIN users db ON db.id = m.disabled_by
      WHERE m.id = ${id}`;
    const roles = await tx`SELECT id, name FROM roles ORDER BY is_system DESC, name`;
    const outlets = await tx`SELECT id, name, code FROM outlets WHERE status <> 'closed' ORDER BY name`;
    const warehouses = await tx`SELECT id, name, code FROM warehouses WHERE status = 'active' ORDER BY name`;
    const owned = m ? await tx`SELECT name FROM outlets WHERE franchise_owner_id = ${m.user_id} ORDER BY name` : [];
    return { m, roles, outlets, warehouses, owned };
  });
  const m = data.m;
  if (!m) notFound();
  const manage = can(ctx.permissions, 'users.manage') && m.user_id !== ctx.userId;
  const t = await getT();
  const active = m.status === 'active';

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <Link href="/users" className="font-semibold text-brand-700 underline">{t('admin.user.allStaff')}</Link>
      <PageHeader title={m.full_name} subtitle={m.role}
        action={<Badge tone={active ? 'green' : 'gray'}>{t(active ? 'admin.status.active' : 'admin.status.disabled')}</Badge>} />
      {error && <Alert>{translateMessage(t, error)}</Alert>}
      <Card>
        <dl className="grid gap-3 sm:grid-cols-2">
          <div><dt className="text-sm text-muted">{t('admin.col.email')}</dt><dd className="break-all font-medium">{m.email}</dd></div>
          <div><dt className="text-sm text-muted">{t('admin.col.mobile')}</dt><dd className="font-medium">{m.phone ?? '—'}</dd></div>
          <div><dt className="text-sm text-muted">{t('admin.col.lastLogin')}</dt><dd className="font-medium">{fmtDateTime(m.last_login_at, t.locale)}</dd></div>
          <div><dt className="text-sm text-muted">{t('admin.user.added')}</dt><dd className="font-medium [overflow-wrap:anywhere]">{m.created_by ? t('admin.user.whenBy', { when: fmtDateTime(m.created_at, t.locale), name: m.created_by }) : fmtDateTime(m.created_at, t.locale)}</dd></div>
          {m.disabled_at && <div><dt className="text-sm text-muted">{t('admin.status.disabled')}</dt><dd className="font-medium [overflow-wrap:anywhere]">{t('admin.user.whenBy', { when: fmtDateTime(m.disabled_at, t.locale), name: m.disabled_by })}</dd></div>}
        </dl>
      </Card>
      {manage && (
        <>
          <Card>
            <h2 className="text-lg font-semibold">{t('admin.user.worksAt')}</h2>
            <p className="mb-3 mt-1 text-muted">{t('admin.user.worksAtBody')}
              {m.role_code === 'franchise_owner' && ` ${data.owned.length ? t('admin.user.ownedList', { names: data.owned.map((o) => o.name).join(', ') }) : t('admin.user.ownedAlways')}`}</p>
            <ScopeForm membershipId={m.id} outletIds={m.outlet_ids} warehouseIds={m.warehouse_ids}
              outlets={data.outlets.map((o) => ({ value: o.id, label: `${o.name} (${o.code})` }))}
              warehouses={data.warehouses.map((w) => ({ value: w.id, label: `${w.name} (${w.code})` }))} />
          </Card>
          <Card><h2 className="mb-3 text-lg font-semibold">{t('admin.user.changeRole')}</h2>
            <RoleForm membershipId={m.id} roleId={m.role_id} roles={data.roles.map((r) => ({ value: r.id, label: r.name }))} />
          </Card>
          {active && (
            <Card>
              <h2 className="text-lg font-semibold">{t('admin.user.forgot')}</h2>
              <p className="mb-3 mt-1 text-muted">{t('admin.user.forgotBody')}</p>
              <ResetPasswordForm membershipId={m.id} name={m.full_name} />
            </Card>
          )}
          <Card>
            <h2 className="text-lg font-semibold">{t(active ? 'admin.user.disableAccess' : 'admin.user.restoreAccess')}</h2>
            <p className="mb-3 mt-1 text-muted">{t(active ? 'admin.user.disableBody' : 'admin.user.restoreBody')}</p>
            <form action={setMemberStatusAction}>
              <input type="hidden" name="membershipId" value={m.id} />
              <input type="hidden" name="status" value={m.status === 'active' ? 'disabled' : 'active'} />
              <SubmitButton variant={m.status === 'active' ? 'danger' : 'primary'}
                confirm={active ? t('admin.user.disableConfirm', { name: m.full_name }) : undefined}>
                {t(active ? 'admin.user.disableAccess' : 'admin.user.restoreAccess')}
              </SubmitButton>
            </form>
          </Card>
        </>
      )}
    </div>
  );
}
