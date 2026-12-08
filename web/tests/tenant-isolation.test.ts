import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, withUser, withPlatform, type Tx } from '../src/lib/db';
import { closeAll, demoIds, owner, rolledBack } from './helpers';

let ids: Awaited<ReturnType<typeof demoIds>>;
beforeAll(async () => { ids = await demoIds(); });
afterAll(closeAll);

const ROLLBACK = new Error('rollback');
/** Run in the given tenant's context and roll back. */
const inTenant = (ctx: { tenantId: string; userId: string }, fn: (tx: Tx) => Promise<unknown>) =>
  withTenant(ctx, async (tx) => { await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });

describe('tenant isolation (row level security)', () => {
  it('a tenant sees only its own rows', async () => {
    await withTenant(ids.iscon, async (tx) => {
      const roles = await tx`SELECT DISTINCT tenant_id FROM roles`;
      expect(roles.map((r) => r.tenant_id)).toEqual([ids.iscon.tenantId]);
      const brands = await tx`SELECT DISTINCT tenant_id FROM brands`;
      expect(brands.map((r) => r.tenant_id)).toEqual([ids.iscon.tenantId]);
      const tenants = await tx`SELECT id FROM tenants`;
      expect(tenants.map((r) => r.id)).toEqual([ids.iscon.tenantId]);
    });
  });

  it('users of another tenant are invisible, even by id', async () => {
    await withTenant(ids.iscon, async (tx) => {
      expect(await tx`SELECT id FROM users WHERE id = ${ids.chai.userId}`).toHaveLength(0);
      const [{ n }] = await tx`SELECT count(*)::int AS n FROM users`;
      const [{ expected }] = await owner`SELECT count(DISTINCT user_id)::int AS expected FROM memberships WHERE tenant_id = ${ids.iscon.tenantId}`;
      expect(n).toBe(expected);
      expect(n).toBeGreaterThanOrEqual(10); // seeded admin + 9 staff
    });
  });

  it('cannot write rows into another tenant', async () => {
    await expect(inTenant(ids.iscon, async (tx) => {
      const [role] = await owner`SELECT id FROM roles WHERE tenant_id = ${ids.chai.tenantId} LIMIT 1`;
      await tx`INSERT INTO memberships (tenant_id, user_id, role_id) VALUES (${ids.chai.tenantId}, ${ids.iscon.userId}, ${role.id})`;
    })).rejects.toThrow(/row-level security/);
  });

  it('cannot attach a role from another tenant (composite foreign key)', async () => {
    const [chaiRole] = await owner`SELECT id FROM roles WHERE tenant_id = ${ids.chai.tenantId} LIMIT 1`;
    await expect(inTenant(ids.iscon, (tx) =>
      tx`UPDATE memberships SET role_id = ${chaiRole.id} WHERE user_id = ${ids.isconCart.userId}`,
    )).rejects.toThrow(/foreign key/);
  });

  it('updates aimed at another tenant change nothing', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const r = await tx`UPDATE tenants SET name = 'hacked' WHERE id = ${ids.chai.tenantId}`;
      expect(r.count).toBe(0);
      const r2 = await tx`UPDATE roles SET name = 'hacked' WHERE tenant_id = ${ids.chai.tenantId}`;
      expect(r2.count).toBe(0);
    });
  });

  it('with no tenant context, tenant data is hidden (fails closed)', async () => {
    await withUser(null, async (tx) => {
      expect(await tx`SELECT 1 FROM roles`).toHaveLength(0);
      expect(await tx`SELECT 1 FROM brands`).toHaveLength(0);
      expect(await tx`SELECT 1 FROM tenants`).toHaveLength(0);
      expect(await tx`SELECT 1 FROM users`).toHaveLength(0);
      expect(await tx`SELECT 1 FROM audit_logs`).toHaveLength(0);
    });
  });

  it('a signed-in user sees their own memberships and tenant names only', async () => {
    await withUser(ids.iscon.userId, async (tx) => {
      const rows = await tx`SELECT t.name FROM memberships m JOIN tenants t ON t.id = m.tenant_id`;
      expect(rows.map((r) => r.name)).toEqual(['Iscon Foods Pvt Ltd']);
    });
  });

  it('the platform role sees every tenant', async () => {
    await withPlatform(null, async (tx) => {
      const [{ n }] = await tx`SELECT count(*)::int AS n FROM tenants`;
      expect(n).toBeGreaterThanOrEqual(2);
    });
  });
});

describe('records are never silently removed or rewritten', () => {
  it('the app role cannot DELETE', async () => {
    await expect(inTenant(ids.iscon, (tx) => tx`DELETE FROM memberships`)).rejects.toThrow(/permission denied/);
    await expect(inTenant(ids.iscon, (tx) => tx`DELETE FROM roles`)).rejects.toThrow(/permission denied/);
  });

  it('audit log is append-only, even for the owner', async () => {
    await expect(inTenant(ids.iscon, (tx) => tx`UPDATE audit_logs SET action = 'x'`)).rejects.toThrow(/permission denied/);
    await expect(inTenant(ids.iscon, (tx) => tx`DELETE FROM audit_logs`)).rejects.toThrow(/permission denied/);
    await expect(rolledBack(() => owner.begin((tx) => tx`UPDATE audit_logs SET action = 'x'`)))
      .rejects.toThrow(/append-only/);
  });

  it('every change is audited with the acting user', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const [role] = await tx`UPDATE roles SET description = 'audit test' WHERE code = 'cart_operator' RETURNING id`;
      const [log] = await tx`SELECT * FROM audit_logs WHERE entity = 'roles' AND entity_id = ${role.id} ORDER BY id DESC LIMIT 1`;
      expect(log.action).toBe('UPDATE');
      expect(log.user_id).toBe(ids.iscon.userId);
      expect(log.tenant_id).toBe(ids.iscon.tenantId);
      expect(log.new_data.description).toBe('audit test');
    });
  });

  it('password hashes never reach the audit log', async () => {
    const [{ n }] = await owner`SELECT count(*)::int AS n FROM audit_logs WHERE new_data ? 'password_hash' OR old_data ? 'password_hash'`;
    expect(n).toBe(0);
  });
});

describe('privilege boundaries', () => {
  it('every table has row level security enabled', async () => {
    const off = await owner`
      SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity`;
    expect(off.map((r) => r.relname)).toEqual([]);
  });

  it('a user cannot make themselves platform admin', async () => {
    await expect(inTenant(ids.iscon, (tx) =>
      tx`UPDATE users SET is_platform_admin = true WHERE id = ${ids.iscon.userId}`,
    )).rejects.toThrow(/permission denied/);
  });

  it('a user cannot edit another user profile', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const r = await tx`UPDATE users SET full_name = 'hacked' WHERE id = ${ids.isconCart.userId}`;
      expect(r.count).toBe(0);
    });
  });

  it('app role cannot change subscriptions or plans', async () => {
    await expect(inTenant(ids.iscon, (tx) => tx`UPDATE subscriptions SET status = 'active'`)).rejects.toThrow(/permission denied/);
    await expect(inTenant(ids.iscon, (tx) => tx`UPDATE subscription_plans SET price_monthly = 0`)).rejects.toThrow(/permission denied/);
  });

  it('admin password reset works only for users who belong to this tenant alone', async () => {
    await inTenant(ids.iscon, async (tx) => {
      const [own] = await tx`SELECT admin_reset_password(${ids.isconCart.userId}, 'scrypt$x') AS ok`;
      expect(own.ok).toBe(true);
      const [other] = await tx`SELECT admin_reset_password(${ids.chai.userId}, 'scrypt$x') AS ok`;
      expect(other.ok).toBe(false);
      const [log] = await tx`SELECT action FROM audit_logs WHERE entity_id = ${ids.isconCart.userId} ORDER BY id DESC LIMIT 1`;
      expect(log.action).toBe('auth.password_reset_by_admin');
    });
    // A user who also belongs to another tenant cannot be reset by either tenant.
    await owner.begin(async (tx) => {
      const [role] = await tx`SELECT id FROM roles WHERE tenant_id = ${ids.chai.tenantId} AND code = 'cart_operator'`;
      await tx`INSERT INTO memberships (tenant_id, user_id, role_id) VALUES (${ids.chai.tenantId}, ${ids.isconCart.userId}, ${role.id})`;
      await tx`SELECT set_config('app.tenant_id', ${ids.iscon.tenantId}, true)`;
      const [r] = await tx`SELECT admin_reset_password(${ids.isconCart.userId}, 'scrypt$x') AS ok`;
      expect(r.ok).toBe(false);
      throw new Error('rollback');
    }).catch((e) => { if (e.message !== 'rollback') throw e; });
  });

  it('invite helper refuses to run without a tenant context', async () => {
    await expect(withUser(ids.iscon.userId, (tx) =>
      tx`SELECT * FROM invite_find_or_create_user('x@y.local', 'X Y', '', 'h')`,
    )).rejects.toThrow(/tenant context required/);
  });
});
