// Password hashing with Node's built-in scrypt (memory-hard; no native dependency).
// Format: scrypt$N$r$p$salt$hash (base64url). Parameters are stored so they can be raised later.
import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';

const scrypt = (pw: string, salt: Buffer, len: number, opts: ScryptOptions) =>
  new Promise<Buffer>((res, rej) => scryptCb(pw, salt, len, opts, (e, k) => (e ? rej(e) : res(k))));

const N = 2 ** 15, R = 8, P = 1, LEN = 32;
const opts = (n: number, r: number, p: number) => ({ N: n, r, p, maxmem: 128 * n * r * 2 });

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password.normalize('NFKC'), salt, LEN, opts(N, R, P));
  return ['scrypt', N, R, P, salt.toString('base64url'), key.toString('base64url')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, hash] = stored.split('$');
  if (alg !== 'scrypt' || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const key = await scrypt(password.normalize('NFKC'), Buffer.from(salt, 'base64url'), expected.length, opts(+n, +r, +p));
  return timingSafeEqual(key, expected);
}

// Used when the email is unknown, so failed logins take the same time either way.
export const DUMMY_HASH = 'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

/** Returns a list of problems in simple English; empty list = acceptable. */
export function passwordProblems(pw: string, email?: string): string[] {
  const out: string[] = [];
  if (pw.length < 10) out.push('Use at least 10 characters.');
  if (pw.length > 128) out.push('Use at most 128 characters.');
  if (!/[a-zA-Z]/.test(pw)) out.push('Add at least one letter.');
  if (!/[0-9]/.test(pw)) out.push('Add at least one number.');
  if (/^(.)\1+$/.test(pw) || /^(0123456789|1234567890|password|qwertyuiop)/i.test(pw)) out.push('This password is too easy to guess.');
  if (email && pw.toLowerCase().includes(email.split('@')[0].toLowerCase())) out.push('Do not use your email name in the password.');
  return out;
}

/** Readable temporary password for new staff, e.g. "Kite-4821-Mango". */
export function temporaryPassword(): string {
  const words = ['Mango', 'Kite', 'River', 'Tiger', 'Lotus', 'Cloud', 'Spice', 'Pearl', 'Maple', 'Comet', 'Coral', 'Ember'];
  const b = randomBytes(4);
  return `${words[b[0] % words.length]}-${1000 + (b.readUInt16BE(1) % 9000)}-${words[b[3] % words.length]}`;
}
