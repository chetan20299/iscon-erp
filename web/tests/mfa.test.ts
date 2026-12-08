// Phase 9: TOTP (RFC 4226 / 6238 vectors), clock drift, replay, recovery codes single-use, secret encryption,
// and that one user can never read another user's MFA rows.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withUser, type Tx } from '../src/lib/db';
import {
  adminResetMfa, base32Decode, base32Encode, beginEnrolment, confirmEnrolment, decryptSecret, encryptSecret, encryptionKey, hotp,
  mfaRow, pendingSecret, recoveryCodesLeft, STEP_SEC, totp, totpMatch, verifyMfaCode,
} from '../src/lib/mfa';
import { scrub } from '../src/lib/log';
import { closeAll, demoIds, owner } from './helpers';

process.env.MFA_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');

let ids: Awaited<ReturnType<typeof demoIds>>;
beforeAll(async () => { ids = await demoIds(); });
afterAll(closeAll);

const ROLLBACK = new Error('rollback');
const asUser = (userId: string, fn: (tx: Tx) => Promise<unknown>) =>
  withUser(userId, async (tx) => { await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });

const RFC_KEY = Buffer.from('12345678901234567890');

describe('TOTP maths', () => {
  it('matches the RFC 4226 HOTP vectors', () => {
    const want = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
    expect(want.map((_, i) => hotp(RFC_KEY, i))).toEqual(want);
  });

  it('matches the RFC 6238 TOTP vectors (8 digits, SHA-1 / SHA-256 / SHA-512)', () => {
    const k256 = Buffer.from('12345678901234567890123456789012');
    const k512 = Buffer.from('1234567890123456789012345678901234567890123456789012345678901234');
    const rows: [number, string, string, string][] = [
      [59, '94287082', '46119246', '90693936'],
      [1111111109, '07081804', '68084774', '25091201'],
      [1111111111, '14050471', '67062674', '99943326'],
      [1234567890, '89005924', '91819424', '93441116'],
      [2000000000, '69279037', '90698825', '38618901'],
      [20000000000, '65353130', '77737706', '47863826'],
    ];
    for (const [t, sha1, sha256, sha512] of rows) {
      expect(totp(RFC_KEY, t * 1000, 8, 'sha1')).toBe(sha1);
      expect(totp(k256, t * 1000, 8, 'sha256')).toBe(sha256);
      expect(totp(k512, t * 1000, 8, 'sha512')).toBe(sha512);
    }
  });

  it('base32 round-trips and matches the RFC 4648 encoding', () => {
    expect(base32Encode(RFC_KEY)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode('gezd gnbv gy3t qojq gezd gnbv gy3t qojq')).toEqual(RFC_KEY);
    const b = randomBytes(20);
    expect(base32Decode(base32Encode(b))).toEqual(b);
  });

  it('accepts ±1 step of clock drift, not ±2, and never the same step twice', () => {
    const now = 1_700_000_000_000, step = Math.floor(now / 1000 / STEP_SEC);
    const at = (d: number) => totp(RFC_KEY, now + d * STEP_SEC * 1000);
    expect(totpMatch(RFC_KEY, at(0), 0, now)).toBe(step);
    expect(totpMatch(RFC_KEY, at(-1), 0, now)).toBe(step - 1);
    expect(totpMatch(RFC_KEY, at(1), 0, now)).toBe(step + 1);
    expect(totpMatch(RFC_KEY, at(-2), 0, now)).toBeNull();
    expect(totpMatch(RFC_KEY, at(2), 0, now)).toBeNull();
    expect(totpMatch(RFC_KEY, at(0), step, now)).toBeNull(); // replay of the accepted code
    expect(totpMatch(RFC_KEY, at(-1), step, now)).toBeNull(); // an older code after a newer one
    expect(totpMatch(RFC_KEY, '12345', 0, now)).toBeNull();
  });
});

describe('secret encryption (AES-256-GCM)', () => {
  it('round-trips, uses a fresh IV each time, and rejects tampering or the wrong key', () => {
    const a = encryptSecret('JBSWY3DPEHPK3PXP'), b = encryptSecret('JBSWY3DPEHPK3PXP');
    expect(a).not.toBe(b);
    expect(a).not.toContain('JBSWY3DPEHPK3PXP');
    expect(decryptSecret(a)).toBe('JBSWY3DPEHPK3PXP');
    const parts = a.split('.');
    const ct = Buffer.from(parts[3], 'base64url'); ct[0] ^= 1;
    expect(() => decryptSecret([...parts.slice(0, 3), ct.toString('base64url')].join('.'))).toThrow();
    expect(() => decryptSecret(a, randomBytes(32))).toThrow();
  });

  it('refuses a missing or short key', () => {
    expect(() => encryptionKey('')).toThrow(/not set/);
    expect(() => encryptionKey('abcd')).toThrow(/32 bytes/);
    expect(encryptionKey('00'.repeat(32))).toHaveLength(32);
  });
});

describe('enrolment and login codes (database)', () => {
  it('enrols, blocks replay, and uses each recovery code once', async () => {
    const uid = ids.iscon.userId;
    await asUser(uid, async (tx) => {
      // Rolled back at the end; start clean in case the account already has MFA in the dev database.
      await tx`UPDATE user_mfa SET enabled_at = NULL WHERE user_id = ${uid}`;
      const secret = (await beginEnrolment(tx, uid))!;
      expect(await pendingSecret(tx, uid)).toBe(secret);
      const row = await mfaRow(tx, uid);
      expect(row!.secret_enc).not.toContain(secret); // stored encrypted
      const key = base32Decode(secret);

      const t0 = Date.now();
      const wrong = ['000000', '111111'].find((c) => totpMatch(key, c, 0, t0) === null)!;
      expect(await confirmEnrolment(tx, uid, wrong, t0)).toBeNull();
      const codes = (await confirmEnrolment(tx, uid, totp(key, t0), t0))!;
      expect(codes).toHaveLength(10);
      expect(new Set(codes).size).toBe(10);
      expect(await beginEnrolment(tx, uid)).toBeNull(); // cannot silently replace an active secret

      // The code used to enrol cannot log in again (same step); the next step's code works once.
      expect(await verifyMfaCode(tx, uid, totp(key, t0), t0)).toBeNull();
      const t1 = t0 + STEP_SEC * 1000;
      expect(await verifyMfaCode(tx, uid, totp(key, t1), t1)).toBe('totp');
      expect(await verifyMfaCode(tx, uid, totp(key, t1), t1)).toBeNull();

      // Recovery codes: case and dashes do not matter; each works once.
      expect(await verifyMfaCode(tx, uid, codes[0].toLowerCase().replace(/-/g, ' '))).toBe('recovery');
      expect(await verifyMfaCode(tx, uid, codes[0])).toBeNull();
      expect(await recoveryCodesLeft(tx, uid)).toBe(9);
      expect(await verifyMfaCode(tx, uid, 'AAAA-BBBB-CCCC-DDDD')).toBeNull();
    });
  });

  it('a user cannot read or change another user’s MFA rows (RLS)', async () => {
    const a = ids.iscon.userId, b = ids.chai.userId;
    // One owner transaction that drops to erp_app as user b, then rolls back: nothing is left behind.
    await owner.begin(async (tx) => {
      await tx`INSERT INTO user_mfa (user_id, secret_enc) VALUES (${a}, ${encryptSecret('X')}) ON CONFLICT (user_id) DO NOTHING`;
      await tx`INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES (${a}, 'h')`;
      await tx`SET LOCAL ROLE erp_app`;
      await tx`SELECT set_config('app.user_id', ${b}, true)`;
      expect(await tx`SELECT 1 FROM user_mfa WHERE user_id = ${a}`).toHaveLength(0);
      expect(await tx`SELECT 1 FROM mfa_recovery_codes WHERE user_id = ${a}`).toHaveLength(0);
      expect(await tx`UPDATE user_mfa SET enabled_at = now() WHERE user_id = ${a} RETURNING 1`).toHaveLength(0);
      await expect(tx.savepoint((sp) => sp`INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES (${a}, 'x')`)).rejects.toThrow();
      await expect(tx.savepoint((sp) => sp`DELETE FROM mfa_recovery_codes`)).rejects.toThrow(); // no DELETE grant
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
  });
});

describe('Super Admin MFA reset', () => {
  it('turns MFA off, revokes unused codes and ends every session of that user only', async () => {
    const u = ids.chai.userId, other = ids.iscon.userId;
    await owner.begin(async (tx) => {
      await tx`INSERT INTO user_mfa (user_id, secret_enc, enabled_at) VALUES (${u}, ${encryptSecret('X')}, now())
               ON CONFLICT (user_id) DO UPDATE SET enabled_at = now()`;
      await tx`INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES (${u}, 'a'), (${u}, 'b'), (${other}, 'c')`;
      await tx`INSERT INTO sessions (id, user_id, expires_at) VALUES ('test-reset-1', ${u}, now() + interval '1 day'), ('test-reset-2', ${other}, now() + interval '1 day')`;
      await tx`SET LOCAL ROLE erp_platform`;
      const r = await adminResetMfa(tx as unknown as Tx, u);
      expect(r.mfaWasOn).toBe(true);
      expect(r.codesRevoked).toBeGreaterThanOrEqual(2);
      expect(r.sessionsEnded).toBeGreaterThanOrEqual(1);
      expect((await tx`SELECT enabled_at FROM user_mfa WHERE user_id = ${u}`)[0].enabled_at).toBeNull();
      expect(await tx`SELECT 1 FROM mfa_recovery_codes WHERE user_id = ${u} AND revoked_at IS NULL AND used_at IS NULL`).toHaveLength(0);
      expect(await tx`SELECT 1 FROM sessions WHERE user_id = ${u} AND revoked_at IS NULL`).toHaveLength(0);
      expect(await tx`SELECT 1 FROM mfa_recovery_codes WHERE user_id = ${other} AND code_hash = 'c' AND revoked_at IS NULL`).toHaveLength(1);
      expect(await tx`SELECT 1 FROM sessions WHERE id = 'test-reset-2' AND revoked_at IS NULL`).toHaveLength(1);
      expect((await adminResetMfa(tx as unknown as Tx, u)).mfaWasOn).toBe(false); // second time: nothing left to do
      await expect(tx.savepoint((sp) => sp`UPDATE user_mfa SET secret_enc = 'x' WHERE user_id = ${u}`)).rejects.toThrow(/permission denied/);
      await expect(tx.savepoint((sp) => sp`DELETE FROM mfa_recovery_codes WHERE user_id = ${u}`)).rejects.toThrow(/permission denied/);
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
  });
});

describe('error log table (0018)', () => {
  it('app may only insert, platform may only read, nobody may delete; stored text is masked', async () => {
    expect(scrub('duplicate for asha.k@example.com phone 9876543210 at row 12')).toBe('duplicate for [email] phone [number] at row 12');
    await owner.begin(async (tx) => {
      await tx`SET LOCAL ROLE erp_app`;
      await tx`INSERT INTO error_logs (source, error, request_id) VALUES ('test', 'Error: x', 'rid-1')`;
      await expect(tx.savepoint((sp) => sp`SELECT * FROM error_logs`)).rejects.toThrow(/permission denied/);
      await expect(tx.savepoint((sp) => sp`DELETE FROM error_logs`)).rejects.toThrow(/permission denied/);
      await tx`RESET ROLE`;
      await tx`SET LOCAL ROLE erp_platform`;
      expect((await tx`SELECT count(*)::int AS n FROM error_logs WHERE request_id = 'rid-1'`)[0].n).toBe(1);
      await expect(tx.savepoint((sp) => sp`UPDATE error_logs SET error = 'y'`)).rejects.toThrow(/permission denied/);
      await expect(tx.savepoint((sp) => sp`DELETE FROM error_logs`)).rejects.toThrow(/permission denied/);
      await expect(tx.savepoint((sp) => sp`INSERT INTO error_logs (source) VALUES ('x')`)).rejects.toThrow(/permission denied/);
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
  });

  it('prune_error_logs (0020) removes only rows older than 90 days, and only erp_platform may run it', async () => {
    await owner.begin(async (tx) => {
      await tx`INSERT INTO error_logs (source, request_id, created_at) VALUES ('test', 'rid-old', now() - interval '91 days'), ('test', 'rid-new', now() - interval '89 days')`;
      await tx`SET LOCAL ROLE erp_app`;
      await expect(tx.savepoint((sp) => sp`SELECT prune_error_logs()`)).rejects.toThrow(/permission denied/);
      await tx`RESET ROLE`;
      await tx`SET LOCAL ROLE erp_platform`;
      expect((await tx`SELECT prune_error_logs() AS n`)[0].n).toBeGreaterThanOrEqual(1);
      const left = await tx`SELECT request_id FROM error_logs WHERE request_id IN ('rid-old', 'rid-new')`;
      expect(left.map((r) => r.request_id)).toEqual(['rid-new']);
      await expect(tx.savepoint((sp) => sp`DELETE FROM error_logs`)).rejects.toThrow(/permission denied/);
      await tx`RESET ROLE`;
      const [acl] = await tx`SELECT has_function_privilege('public', 'prune_error_logs()', 'EXECUTE') AS pub,
        has_function_privilege('erp_app', 'prune_error_logs()', 'EXECUTE') AS app, p.prosecdef, p.proconfig
        FROM pg_proc p WHERE p.proname = 'prune_error_logs'`;
      expect(acl).toMatchObject({ pub: false, app: false, prosecdef: true, proconfig: ['search_path=public, pg_temp'] });
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
  });
});
