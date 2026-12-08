// Shared test helpers.
import postgres from 'postgres';

/** Businesses registered by tests (@e2e.local) are throw-away: mark them demo so the Super Admin is not asked for
 *  two-step login (required once any real business exists). The MFA rule itself is tested in mfa.spec.ts. */
export async function markTestBusinessesDemo() {
  process.loadEnvFile('.env.local');
  const db = postgres(process.env.DATABASE_URL_OWNER!, { max: 1, onnotice: () => {} });
  await db`UPDATE tenants SET is_demo = true WHERE NOT is_demo AND id IN (SELECT m.tenant_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email LIKE '%@e2e.local')`;
  await db.end();
}

/** Sign-ups are limited to 5 per network per hour; a full test run registers more than that from one machine.
 *  Age the earlier sign-up marks (dev database only) so the limit itself stays as it is in the app. */
export async function allowTestSignup() {
  process.loadEnvFile('.env.local');
  const db = postgres(process.env.DATABASE_URL_OWNER!, { max: 1, onnotice: () => {} });
  await db`UPDATE login_attempts SET created_at = created_at - interval '2 hours' WHERE email = '#register' AND created_at > now() - interval '1 hour'`;
  await db.end();
}
