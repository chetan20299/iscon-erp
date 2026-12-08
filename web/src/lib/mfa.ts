// Two-step login: TOTP (RFC 6238 / RFC 4226) with node:crypto only, AES-256-GCM secrets at rest,
// single-use recovery codes. Works with Google Authenticator, Microsoft Authenticator, Authy, 1Password.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Tx } from './db';

export const STEP_SEC = 30;
export const DIGITS = 6;
export const DRIFT_STEPS = 1; // accept the previous and next 30-second code too (phone clock drift)
export const RECOVERY_CODE_COUNT = 10;
export const ISSUER = 'Iscon ERP';

// ---------- base32 (RFC 4648, no padding) ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('Invalid base32');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

// ---------- HOTP / TOTP ----------
export type Algorithm = 'sha1' | 'sha256' | 'sha512';

export function hotp(key: Buffer, counter: number, digits = DIGITS, algorithm: Algorithm = 'sha1'): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac(algorithm, key).update(msg).digest();
  const o = h[h.length - 1] & 0xf;
  const bin = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

export const stepAt = (ms: number) => Math.floor(ms / 1000 / STEP_SEC);

export function totp(key: Buffer, ms = Date.now(), digits = DIGITS, algorithm: Algorithm = 'sha1') {
  return hotp(key, stepAt(ms), digits, algorithm);
}

/**
 * The time step the code belongs to (now ±DRIFT_STEPS), or null. Steps at or before lastStep are refused,
 * so a code seen over someone's shoulder cannot be replayed.
 */
export function totpMatch(key: Buffer, code: string, lastStep: number, ms = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const now = stepAt(ms);
  for (let d = 0; d <= 2 * DRIFT_STEPS; d++) {
    const s = now + (d % 2 ? -1 : 1) * Math.ceil(d / 2); // now, now-1, now+1, …
    if (s <= lastStep) continue;
    if (timingSafeEqual(Buffer.from(hotp(key, s)), Buffer.from(code))) return s;
  }
  return null;
}

export const newSecret = () => base32Encode(randomBytes(20)); // 160 bits, as RFC 4226 recommends

/** otpauth:// link: opens the authenticator app on a phone; desktop users type the secret instead. */
export function otpauthUri(secret: string, account: string) {
  const label = encodeURIComponent(`${ISSUER}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(ISSUER)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SEC}`;
}

// ---------- secret encryption at rest (AES-256-GCM) ----------
/** MFA_ENCRYPTION_KEY: 32 random bytes as 64 hex chars or base64. Generate: openssl rand -hex 32 */
export function encryptionKey(raw = process.env.MFA_ENCRYPTION_KEY): Buffer {
  if (!raw) throw new Error('MFA_ENCRYPTION_KEY is not set (32 bytes, e.g. `openssl rand -hex 32`).');
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error('MFA_ENCRYPTION_KEY must be 32 bytes (64 hex characters).');
  return key;
}

export function encryptSecret(plain: string, key = encryptionKey()): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv, c.getAuthTag(), ct].map((x) => (typeof x === 'string' ? x : x.toString('base64url'))).join('.');
}

export function decryptSecret(stored: string, key = encryptionKey()): string {
  const [v, iv, tag, ct] = stored.split('.');
  if (v !== 'v1' || !ct) throw new Error('Unknown MFA secret format');
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
}

// ---------- recovery codes ----------
/** "ABCD-EFGH-JKLM-NPQR": 16 base32 characters = 80 random bits. */
export function newRecoveryCodes(n = RECOVERY_CODE_COUNT): string[] {
  return Array.from({ length: n }, () => base32Encode(randomBytes(10)).match(/.{4}/g)!.join('-'));
}
export const normalizeRecoveryCode = (c: string) => c.toUpperCase().replace(/[^A-Z2-7]/g, '');
export const hashRecoveryCode = (c: string) => createHash('sha256').update(normalizeRecoveryCode(c)).digest('hex');
export const looksLikeRecoveryCode = (c: string) => normalizeRecoveryCode(c).length === 16;

// ---------- database steps (run inside withUser / withTenant for the user themself) ----------
export type MfaRow = { secret_enc: string; enabled_at: Date | null; last_step: string };

export async function mfaRow(tx: Tx, userId: string) {
  const [r] = await tx<MfaRow[]>`SELECT secret_enc, enabled_at, last_step FROM user_mfa WHERE user_id = ${userId}`;
  return r ?? null;
}

/** Starts (or restarts) set-up with a fresh secret. Returns the base32 secret, or null while MFA is already on. */
export async function beginEnrolment(tx: Tx, userId: string): Promise<string | null> {
  const secret = newSecret();
  const enc = encryptSecret(secret);
  const [r] = await tx`
    INSERT INTO user_mfa (user_id, secret_enc) VALUES (${userId}, ${enc})
    ON CONFLICT (user_id) DO UPDATE SET secret_enc = EXCLUDED.secret_enc, last_step = 0 WHERE user_mfa.enabled_at IS NULL
    RETURNING user_id`;
  return r ? secret : null;
}

/** The secret of a set-up in progress, or null. */
export async function pendingSecret(tx: Tx, userId: string): Promise<string | null> {
  const r = await mfaRow(tx, userId);
  return r && !r.enabled_at ? decryptSecret(r.secret_enc) : null;
}

/** Replaces any unused recovery codes with a new set; returns the plain codes to show once. */
export async function issueRecoveryCodes(tx: Tx, userId: string): Promise<string[]> {
  const codes = newRecoveryCodes();
  await tx`UPDATE mfa_recovery_codes SET revoked_at = now() WHERE user_id = ${userId} AND used_at IS NULL AND revoked_at IS NULL`;
  await tx`INSERT INTO mfa_recovery_codes (user_id, code_hash) SELECT ${userId}, unnest(${codes.map(hashRecoveryCode)}::text[])`;
  return codes;
}

/** Confirms set-up with the first code from the app; turns MFA on and returns recovery codes, or null if the code is wrong. */
export async function confirmEnrolment(tx: Tx, userId: string, code: string, ms = Date.now()): Promise<string[] | null> {
  const [r] = await tx<MfaRow[]>`SELECT secret_enc, enabled_at, last_step FROM user_mfa WHERE user_id = ${userId} FOR UPDATE`;
  if (!r || r.enabled_at) return null;
  const step = totpMatch(base32Decode(decryptSecret(r.secret_enc)), code.trim(), Number(r.last_step), ms);
  if (step === null) return null;
  await tx`UPDATE user_mfa SET enabled_at = now(), last_step = ${step} WHERE user_id = ${userId}`;
  return issueRecoveryCodes(tx, userId);
}

/** Checks a 6-digit code (once per time step) or an unused recovery code (once ever). */
export async function verifyMfaCode(tx: Tx, userId: string, input: string, ms = Date.now()): Promise<'totp' | 'recovery' | null> {
  const code = input.trim();
  const [r] = await tx<MfaRow[]>`SELECT secret_enc, enabled_at, last_step FROM user_mfa WHERE user_id = ${userId} FOR UPDATE`;
  if (!r?.enabled_at) return null;
  if (/^\d{6}$/.test(code.replace(/\s/g, ''))) {
    const step = totpMatch(base32Decode(decryptSecret(r.secret_enc)), code.replace(/\s/g, ''), Number(r.last_step), ms);
    if (step === null) return null;
    await tx`UPDATE user_mfa SET last_step = ${step} WHERE user_id = ${userId}`;
    return 'totp';
  }
  if (!looksLikeRecoveryCode(code)) return null;
  const [used] = await tx`
    UPDATE mfa_recovery_codes SET used_at = now()
    WHERE user_id = ${userId} AND code_hash = ${hashRecoveryCode(code)} AND used_at IS NULL AND revoked_at IS NULL
    RETURNING id`;
  return used ? 'recovery' : null;
}

/** Turns MFA off and voids the recovery codes. The row stays (no deletes); set-up again makes a new secret. */
export async function disableMfa(tx: Tx, userId: string) {
  await tx`UPDATE user_mfa SET enabled_at = NULL WHERE user_id = ${userId}`;
  await tx`UPDATE mfa_recovery_codes SET revoked_at = now() WHERE user_id = ${userId} AND used_at IS NULL AND revoked_at IS NULL`;
}

/**
 * Super Admin reset for a locked-out user (lost phone and codes), run as erp_platform after the admin checked who
 * is asking: MFA off, unused recovery codes revoked, every session ended. Nothing is deleted. If MFA is required
 * for the user, the next login asks them to set it up again.
 */
export async function adminResetMfa(tx: Tx, userId: string) {
  const mfa = await tx`UPDATE user_mfa SET enabled_at = NULL WHERE user_id = ${userId} AND enabled_at IS NOT NULL`;
  const codes = await tx`UPDATE mfa_recovery_codes SET revoked_at = now() WHERE user_id = ${userId} AND used_at IS NULL AND revoked_at IS NULL`;
  const sessions = await tx`UPDATE sessions SET revoked_at = now() WHERE user_id = ${userId} AND revoked_at IS NULL`;
  return { mfaWasOn: mfa.count > 0, codesRevoked: codes.count, sessionsEnded: sessions.count };
}

export async function recoveryCodesLeft(tx: Tx, userId: string) {
  const [{ n }] = await tx<{ n: number }[]>`
    SELECT count(*)::int AS n FROM mfa_recovery_codes WHERE user_id = ${userId} AND used_at IS NULL AND revoked_at IS NULL`;
  return n;
}
