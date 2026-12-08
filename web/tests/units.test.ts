import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword, passwordProblems, DUMMY_HASH, temporaryPassword } from '../src/lib/password';
import { ALL_PERMISSIONS, SYSTEM_ROLES, can, isPermission } from '../src/lib/permissions';
import { withinLimit } from '../src/lib/plans';

describe('passwords', () => {
  it('hashes and verifies', async () => {
    const h = await hashPassword('Correct-Horse-42');
    expect(h).toMatch(/^scrypt\$/);
    expect(await verifyPassword('Correct-Horse-42', h)).toBe(true);
    expect(await verifyPassword('wrong', h)).toBe(false);
    expect(await hashPassword('Correct-Horse-42')).not.toBe(h); // salted
  });
  it('dummy hash never matches', async () => {
    expect(await verifyPassword('anything', DUMMY_HASH)).toBe(false);
  });
  it('enforces the password policy', () => {
    expect(passwordProblems('short1')).not.toHaveLength(0);
    expect(passwordProblems('onlyletterslong')).toContain('Add at least one number.');
    expect(passwordProblems('rakesh12345', 'rakesh@x.in')).toContain('Do not use your email name in the password.');
    expect(passwordProblems('Mango-Tree-2026')).toEqual([]);
    expect(passwordProblems(temporaryPassword())).toEqual([]);
  });
});

describe('permissions', () => {
  it('system roles use only known permission keys', () => {
    for (const r of SYSTEM_ROLES) for (const p of r.permissions) expect(isPermission(p)).toBe(true);
  });
  it('brand admin template holds every permission', () => {
    expect(SYSTEM_ROLES.find((r) => r.code === 'brand_admin')!.permissions).toEqual(ALL_PERMISSIONS);
  });
  it('cart operator cannot manage users or approve payments', () => {
    const cart = SYSTEM_ROLES.find((r) => r.code === 'cart_operator')!.permissions;
    expect(can(cart, 'users.manage')).toBe(false);
    expect(can(cart, 'payments.approve')).toBe(false);
    expect(can(cart, 'sales.record')).toBe(true);
  });
});

describe('plan limits', () => {
  it('null or missing limit means unlimited', () => {
    expect(withinLimit({ max_users: null }, 'max_users', 10_000)).toBe(true);
    expect(withinLimit({}, 'max_users', 10_000)).toBe(true);
    expect(withinLimit({ max_users: 5 }, 'max_users', 4)).toBe(true);
    expect(withinLimit({ max_users: 5 }, 'max_users', 5)).toBe(false);
  });
});
