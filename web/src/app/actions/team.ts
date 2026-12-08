'use server';
// Staff (memberships) and roles. Every action re-checks permission on the server.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { withTenant, withUser, type Tx } from '@/lib/db';
import { UserError, isUniqueViolation } from '@/lib/errors';
import { email, optional, parseForm, phone, req, runAction, uuid, type FormState } from '@/lib/forms';
import { getT } from '@/lib/i18n/server';
import { hashPassword, temporaryPassword } from '@/lib/password';
import { isPermission } from '@/lib/permissions';
import { withinLimit } from '@/lib/plans';
import { hit, waitText } from '@/lib/ratelimit';
import { isOutletOnly } from '@/lib/scope';
import { getSession, requireTenant, type TenantContext } from '@/lib/session';
import { rememberLanguage } from './i18n';

/** Nobody may hand out access they do not have themselves. */
async function assertCanGrantRole(tx: Tx, ctx: TenantContext, roleId: string) {
  const [role] = await tx<{ code: string | null; permissions: string[]; outlet_only: boolean }[]>`SELECT code, permissions, outlet_only FROM roles WHERE id = ${roleId}`;
  if (!role) throw new UserError('Please choose a valid role.');
  const isAdmin = ctx.role.code === 'brand_admin';
  if (role.code === 'brand_admin' && !isAdmin) throw new UserError('Only a Brand Admin can give Brand Admin access.');
  const missing = role.permissions.filter((p) => !ctx.permissions.includes(p));
  if (missing.length && !isAdmin) throw new UserError('This role has permissions you do not have, so you cannot assign it.');
  if (!role.outlet_only && isOutletOnly(ctx) && !isAdmin) throw new UserError('This role can use warehouses, so you cannot assign it.');
}

/** Nobody may reset, disable or re-role someone who holds access they do not have themselves (takeover by reset). */
function assertCanManageMember(ctx: TenantContext, target: { role_code: string | null; permissions: string[] }) {
  if (ctx.role.code === 'brand_admin') return;
  if (target.role_code === 'brand_admin') throw new UserError('Only a Brand Admin can change a Brand Admin.');
  if (target.permissions.some((p) => !ctx.permissions.includes(p))) throw new UserError('This person has access that you do not have, so only a Brand Admin can change their account.');
}

const inviteSchema = z.object({ fullName: req('Name'), email, phone, roleId: uuid });

export async function inviteUserAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('users.manage');
    const p = parseForm(inviteSchema, fd);
    if (!p.ok) return p.state;
    const d = p.data;
    const tempPassword = temporaryPassword();
    const hash = await hashPassword(tempPassword);
    const t = await getT();

    const created = await withTenant(ctx, async (tx) => {
      const [{ n }] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM memberships WHERE status = 'active'`;
      if (!withinLimit(ctx.subscription?.limits ?? {}, 'max_users', n)) {
        throw new UserError(t('err.admin.planUsers', { n: ctx.subscription?.limits.max_users }));
      }
      await assertCanGrantRole(tx, ctx, d.roleId);
      const [u] = await tx<{ user_id: string; created: boolean }[]>`
        SELECT * FROM invite_find_or_create_user(${d.email}, ${d.fullName}, ${d.phone ?? ''}, ${hash})`;
      try {
        await tx`INSERT INTO memberships (tenant_id, user_id, role_id, created_by)
                 VALUES (${ctx.tenantId}, ${u.user_id}, ${d.roleId}, ${ctx.userId})`;
      } catch (e) {
        if (isUniqueViolation(e)) throw new UserError('This person is already in your team.');
        throw e;
      }
      return u.created;
    });
    revalidatePath('/users');
    return created
      ? { ok: t('ok.admin.added', { name: d.fullName }), data: { email: d.email, tempPassword } }
      : { ok: t('ok.admin.existing', { name: d.fullName }) };
  });
}

const updateMemberSchema = z.object({ membershipId: uuid, roleId: uuid });

export async function updateMemberRoleAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('users.manage');
    const p = parseForm(updateMemberSchema, fd);
    if (!p.ok) return p.state;
    await withTenant(ctx, async (tx) => {
      const [m] = await tx<{ user_id: string; role_code: string | null; permissions: string[] }[]>`
        SELECT m.user_id, r.code AS role_code, r.permissions FROM memberships m JOIN roles r ON r.id = m.role_id WHERE m.id = ${p.data.membershipId}`;
      if (!m) throw new UserError('Staff member not found.');
      if (m.user_id === ctx.userId) throw new UserError('You cannot change your own role. Ask another admin.');
      assertCanManageMember(ctx, m);
      await assertCanGrantRole(tx, ctx, p.data.roleId);
      if (m.role_code === 'brand_admin') await assertAnotherAdmin(tx, m.user_id);
      await tx`UPDATE memberships SET role_id = ${p.data.roleId} WHERE id = ${p.data.membershipId}`;
    });
    revalidatePath('/users');
    return { ok: 'Role updated.' };
  });
}

async function assertAnotherAdmin(tx: Tx, exceptUserId: string) {
  const [{ n }] = await tx<{ n: number }[]>`
    SELECT count(*)::int AS n FROM memberships m JOIN roles r ON r.id = m.role_id
    WHERE r.code = 'brand_admin' AND m.status = 'active' AND m.user_id <> ${exceptUserId}`;
  if (n === 0) throw new UserError('There must always be at least one active Brand Admin.');
}

/** Disable = user leaves the company. History stays; their sessions for this business end now. */
export async function setMemberStatusAction(fd: FormData) {
  const ctx = await requireTenant('users.manage');
  const { membershipId, status } = z.object({ membershipId: uuid, status: z.enum(['active', 'disabled']) }).parse(Object.fromEntries(fd));
  let error = '';
  await withTenant(ctx, async (tx) => {
    const [m] = await tx<{ user_id: string; role_code: string | null; permissions: string[] }[]>`
      SELECT m.user_id, r.code AS role_code, r.permissions FROM memberships m JOIN roles r ON r.id = m.role_id WHERE m.id = ${membershipId}`;
    if (!m || m.user_id === ctx.userId) return; // cannot disable yourself
    assertCanManageMember(ctx, m);
    if (status === 'disabled') {
      if (m.role_code === 'brand_admin') {
        if (ctx.role.code !== 'brand_admin') return;
        await assertAnotherAdmin(tx, m.user_id);
      }
      await tx`UPDATE memberships SET status = 'disabled', disabled_at = now(), disabled_by = ${ctx.userId} WHERE id = ${membershipId}`;
      await tx`UPDATE sessions SET revoked_at = now() WHERE user_id = ${m.user_id} AND tenant_id = ${ctx.tenantId} AND revoked_at IS NULL`;
    } else {
      const [{ n }] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM memberships WHERE status = 'active'`;
      if (!withinLimit(ctx.subscription?.limits ?? {}, 'max_users', n)) throw new UserError((await getT())('err.admin.planUsers', { n: ctx.subscription?.limits.max_users }));
      await tx`UPDATE memberships SET status = 'active', disabled_at = NULL, disabled_by = NULL WHERE id = ${membershipId}`;
    }
  }).catch((e) => { if (e instanceof UserError) error = e.message; else throw e; });
  revalidatePath('/users');
  redirect(`/users/${membershipId}${error ? `?error=${encodeURIComponent(error)}` : ''}`);
}

/** New temporary password for a staff member who forgot theirs. Shown once; they must change it. */
export async function resetMemberPasswordAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('users.manage');
    const p = parseForm(z.object({ membershipId: uuid }), fd);
    if (!p.ok) return p.state;
    const rl = await hit(`pwreset:user:${ctx.userId}`, 10, 3600);
    if (!rl.ok) throw new UserError((await getT())('err.admin.tooManyResets', { wait: waitText(rl.retryAfter) }));
    const tempPassword = temporaryPassword();
    const hash = await hashPassword(tempPassword);
    await withTenant(ctx, async (tx) => {
      const [m] = await tx<{ user_id: string; role_code: string | null; permissions: string[] }[]>`
        SELECT m.user_id, r.code AS role_code, r.permissions FROM memberships m JOIN roles r ON r.id = m.role_id WHERE m.id = ${p.data.membershipId}`;
      if (!m) throw new UserError('Staff member not found.');
      if (m.user_id === ctx.userId) throw new UserError('Use My Account to change your own password.');
      assertCanManageMember(ctx, m);
      const [{ ok }] = await tx<{ ok: boolean }[]>`SELECT admin_reset_password(${m.user_id}, ${hash}) AS ok`;
      if (!ok) throw new UserError('This person also uses another business on this platform, so only they can change their password (or contact support).');
    });
    return { ok: 'New temporary password created. They were logged out everywhere.', data: { tempPassword } };
  });
}

const roleSchema = z.object({
  id: z.uuid().optional().or(z.literal('').transform(() => undefined)),
  name: req('Role name', 60),
  description: optional(200),
});

export async function saveRoleAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const ctx = await requireTenant('roles.manage');
    const p = parseForm(roleSchema, fd);
    if (!p.ok) return p.state;
    const perms = [...new Set(fd.getAll('permissions').map(String).filter(isPermission))];
    const outletOnly = fd.get('outletOnly') === 'on';
    if (ctx.role.code !== 'brand_admin') {
      const missing = perms.filter((x) => !ctx.permissions.includes(x));
      if (missing.length) throw new UserError('You cannot give permissions that you do not have yourself.');
    }
    const mustStayOutletOnly = () => {
      if (!outletOnly && isOutletOnly(ctx) && ctx.role.code !== 'brand_admin') throw new UserError('You work at outlets only, so your roles must be “outlets only” too.');
    };
    const id = await withTenant(ctx, async (tx) => {
      try {
        if (p.data.id) {
          const [r] = await tx<{ code: string | null }[]>`SELECT code FROM roles WHERE id = ${p.data.id}`;
          if (!r) throw new UserError('Role not found.');
          if (r.code === 'brand_admin') throw new UserError('Brand Admin always has full access and cannot be edited.');
          if (ctx.role.id === p.data.id && ctx.role.code !== 'brand_admin') throw new UserError('You cannot edit your own role.');
          if (!r.code) mustStayOutletOnly();
          // System roles keep their outlet-only setting; only custom roles can change it.
          await tx`UPDATE roles SET name = ${p.data.name}, description = ${p.data.description ?? ''}, permissions = ${perms},
                   outlet_only = CASE WHEN code IS NULL THEN ${outletOnly} ELSE outlet_only END WHERE id = ${p.data.id}`;
          return p.data.id;
        }
        mustStayOutletOnly();
        const [r] = await tx<{ id: string }[]>`
          INSERT INTO roles (tenant_id, name, description, permissions, outlet_only)
          VALUES (${ctx.tenantId}, ${p.data.name}, ${p.data.description ?? ''}, ${perms}, ${outletOnly}) RETURNING id`;
        return r.id;
      } catch (e) {
        if (isUniqueViolation(e)) throw new UserError('A role with this name already exists.');
        throw e;
      }
    });
    revalidatePath('/roles');
    redirect(`/roles/${id}?saved=1`);
  });
}

const profileSchema = z.object({ fullName: req('Name'), phone, language: z.enum(['en', 'hi', 'gu']) });

export async function updateProfileAction(_: FormState, fd: FormData): Promise<FormState> {
  return runAction(fd, async () => {
    const session = await getSession();
    if (!session) redirect('/login');
    const p = parseForm(profileSchema, fd);
    if (!p.ok) return p.state;
    await withUser(session.user.id, (tx) => tx`
      UPDATE users SET full_name = ${p.data.fullName}, phone = ${p.data.phone ?? null}, preferred_language = ${p.data.language}
      WHERE id = ${session.user.id}`);
    await rememberLanguage(p.data.language);
    revalidatePath('/', 'layout'); // the whole app re-renders in the chosen language
    return { ok: 'Saved.' };
  });
}
