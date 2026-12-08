// Creates a new SaaS customer: tenant, first brand, system roles, admin user, trial subscription.
// Runs inside a platform transaction (the tenant does not exist yet, so there is no tenant context).
import type { Tx } from './db.ts';
import { SYSTEM_ROLES } from './permissions.ts';
import { OUTLET_ROLE_CODES } from './scope.ts';
import { UserError, isUniqueViolation } from './errors.ts';

export type RegisterInput = {
  tenantName: string;
  brandName: string;
  brandCode: string;
  industry: string;
  state?: string;
  city?: string;
  adminName: string;
  adminEmail: string;
  adminPhone?: string;
  adminPasswordHash: string;
};

export async function registerTenant(tx: Tx, i: RegisterInput) {
  const email = i.adminEmail.trim().toLowerCase();
  const [taken] = await tx`SELECT 1 FROM users WHERE email = ${email}`;
  if (taken) throw new UserError('This email is already registered. Please log in instead.');

  const [plan] = await tx<{ id: string; trial_days: number }[]>`
    SELECT id, trial_days FROM subscription_plans WHERE code = 'free_trial' AND is_active`;
  if (!plan) throw new Error('free_trial plan is missing or inactive');

  const [tenant] = await tx<{ id: string }[]>`
    INSERT INTO tenants (name, contact_email, contact_phone, state, city)
    VALUES (${i.tenantName.trim()}, ${email}, ${i.adminPhone || null}, ${i.state || null}, ${i.city || null})
    RETURNING id`;
  const [brand] = await tx<{ id: string }[]>`
    INSERT INTO brands (tenant_id, name, code, industry)
    VALUES (${tenant.id}, ${i.brandName.trim()}, ${i.brandCode}, ${i.industry}) RETURNING id`;

  await tx`SELECT seed_default_units(${tenant.id})`;

  let adminRoleId = '';
  for (const r of SYSTEM_ROLES) {
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO roles (tenant_id, code, name, description, is_system, permissions, outlet_only)
      VALUES (${tenant.id}, ${r.code}, ${r.name}, ${r.description}, true, ${r.permissions}, ${OUTLET_ROLE_CODES.includes(r.code)}) RETURNING id`;
    if (r.code === 'brand_admin') adminRoleId = row.id;
  }

  let userId: string;
  try {
    [{ id: userId }] = await tx<{ id: string }[]>`
      INSERT INTO users (email, full_name, phone, password_hash)
      VALUES (${email}, ${i.adminName.trim()}, ${i.adminPhone || null}, ${i.adminPasswordHash}) RETURNING id`;
  } catch (e) {
    if (isUniqueViolation(e)) throw new UserError('This email is already registered. Please log in instead.');
    throw e;
  }

  await tx`INSERT INTO memberships (tenant_id, user_id, role_id, created_by) VALUES (${tenant.id}, ${userId}, ${adminRoleId}, ${userId})`;
  await tx`
    INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at, current_period_end)
    VALUES (${tenant.id}, ${plan.id}, 'trialing',
            now() + make_interval(days => ${plan.trial_days}), now() + make_interval(days => greatest(${plan.trial_days}, 1)))`;

  return { tenantId: tenant.id, brandId: brand.id, userId };
}
