// Applies migrations/*.sql in order, once each, as the database owner.
// Usage: npm run db:migrate
import { readdirSync, readFileSync } from 'node:fs';
import postgres from 'postgres';

const ownerUrl = process.env.DATABASE_URL_OWNER;
if (!ownerUrl) throw new Error('DATABASE_URL_OWNER is not set');
const sql = postgres(ownerUrl, { max: 1, onnotice: () => {} });

await sql`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
const done = new Set((await sql<{ name: string }[]>`SELECT name FROM schema_migrations`).map((r) => r.name));
const dir = new URL('../migrations/', import.meta.url);

for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
  if (done.has(file)) continue;
  await sql.begin(async (tx) => {
    await tx.unsafe(readFileSync(new URL(file, dir), 'utf8'));
    await tx`INSERT INTO schema_migrations (name) VALUES (${file})`;
  });
  console.log('applied', file);
}

// Login passwords for the app roles come from their connection URLs (single source of truth).
for (const [role, envName] of [['erp_app', 'DATABASE_URL_APP'], ['erp_platform', 'DATABASE_URL_PLATFORM']]) {
  const url = process.env[envName];
  if (!url) throw new Error(`${envName} is not set`);
  const password = decodeURIComponent(new URL(url).password);
  if (!password) throw new Error(`${envName} has no password`);
  await sql.unsafe(`ALTER ROLE ${role} LOGIN PASSWORD '${password.replaceAll("'", "''")}'`);
}
console.log('migrations up to date');
await sql.end();
