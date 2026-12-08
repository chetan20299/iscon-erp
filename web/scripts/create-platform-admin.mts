// Creates a Super Admin account and prints a one-time password (change it at first login).
// Usage: npm run create-platform-admin -- admin@example.com "Full Name"
import { randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { hashPassword } from '../src/lib/password.ts';

const [email, fullName] = process.argv.slice(2);
if (!email || !fullName) throw new Error('Usage: npm run create-platform-admin -- <email> "<full name>"');
const url = process.env.DATABASE_URL_OWNER;
if (!url) throw new Error('DATABASE_URL_OWNER is not set');

const password = randomBytes(12).toString('base64url') + '7a';
const sql = postgres(url, { max: 1 });
const rows = await sql`
  INSERT INTO users (email, full_name, password_hash, is_platform_admin, must_change_password)
  VALUES (${email.trim().toLowerCase()}, ${fullName}, ${await hashPassword(password)}, true, true)
  ON CONFLICT (email) DO NOTHING RETURNING id`;
console.log(rows.length ? `Created. One-time password: ${password}` : 'A user with that email already exists. Nothing changed.');
await sql.end();
