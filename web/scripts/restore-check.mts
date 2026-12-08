// Restore drill: restores a backup into a scratch database and checks every table's row count against the
// counts saved with the backup. Exit code 1 on any difference. The scratch database is dropped afterwards
// unless --keep is given. NEVER point RESTORE_DATABASE_URL at the live database.
// Usage: node --env-file=.env.local scripts/restore-check.mts backups/erp-XXXX.dump [--keep]
//   RESTORE_DATABASE_URL  an EMPTY database to restore into; if unset, a database named erp_restore_check_<time>
//                         is created on the server of DATABASE_URL_OWNER (needs CREATEDB).
//   PG_DOCKER=iscon-db-1  use the pg_restore inside the local Docker database container.
import { existsSync, readFileSync } from 'node:fs';
import postgres from 'postgres';
import { pgTool, rowCounts } from './pg-tools.mts';

const file = process.argv[2];
if (!file || !existsSync(file)) throw new Error('Usage: restore-check.mts <backup.dump> [--keep]');
const saved = JSON.parse(readFileSync(file.replace(/\.dump$/, '.counts.json'), 'utf8')) as { migration: string; counts: Record<string, number> };
const keep = process.argv.includes('--keep');

let target = process.env.RESTORE_DATABASE_URL;
let created: string | null = null;
const admin = process.env.DATABASE_URL_OWNER ? postgres(process.env.DATABASE_URL_OWNER, { max: 1, onnotice: () => {} }) : null;
if (!target) {
  if (!admin) throw new Error('Set RESTORE_DATABASE_URL or DATABASE_URL_OWNER');
  created = `erp_restore_check_${Date.now()}`;
  await admin.unsafe(`CREATE DATABASE ${created}`);
  const u = new URL(process.env.DATABASE_URL_OWNER!);
  u.pathname = `/${created}`;
  target = u.toString();
}
if (target === process.env.DATABASE_URL_OWNER) throw new Error('Refusing to restore over the live database');

let failed = false;
const t0 = Date.now();
try {
  await pgTool('pg_restore', target, ['--exit-on-error', '--no-owner', '--single-transaction'], { stdinFile: file });
  const db = postgres(target, { max: 1, onnotice: () => {} });
  try {
    const got = await rowCounts(db);
    const [{ migration }] = await db<{ migration: string }[]>`SELECT max(name) AS migration FROM schema_migrations`;
    for (const [t, n] of Object.entries(saved.counts)) {
      if (got[t] !== n) { failed = true; console.error(`MISMATCH ${t}: backup ${n}, restored ${got[t] ?? 'missing'}`); }
    }
    if (migration !== saved.migration) { failed = true; console.error(`MISMATCH latest migration: ${saved.migration} vs ${migration}`); }
    const rows = Object.values(got).reduce((a, b) => a + b, 0);
    console.log(`${failed ? 'FAILED' : 'OK'}: ${Object.keys(got).length} tables, ${rows} rows, migration ${migration}, restored in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  } finally {
    await db.end();
  }
} finally {
  if (created && !keep) await admin!.unsafe(`DROP DATABASE IF EXISTS ${created} WITH (FORCE)`);
  else if (created) console.log(`kept scratch database ${created}`);
  await admin?.end();
}
process.exit(failed ? 1 : 0);
