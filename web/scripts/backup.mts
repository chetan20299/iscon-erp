// Database backup: pg_dump (custom format) plus exact row counts taken from the SAME snapshot, so
// restore-check.mts can prove the restore is complete.
// Usage: node --env-file=.env.local scripts/backup.mts [--out backups]
//   BACKUP_DATABASE_URL (default DATABASE_URL_OWNER) — use a DIRECT connection, not a transaction pooler.
//   PG_DOCKER=iscon-db-1 to use the pg_dump inside the local Docker database container.
// Files: <out>/erp-<UTC time>.dump and .counts.json. Keep them off the database host (e.g. encrypted cloud storage).
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import postgres from 'postgres';
import { pgTool, rowCounts } from './pg-tools.mts';

const url = process.env.BACKUP_DATABASE_URL ?? process.env.DATABASE_URL_OWNER;
if (!url) throw new Error('Set BACKUP_DATABASE_URL or DATABASE_URL_OWNER');
const outIdx = process.argv.indexOf('--out');
const outDir = resolve(outIdx > 0 ? process.argv[outIdx + 1] : 'backups');
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, 'Z');
const file = join(outDir, `erp-${stamp}.dump`);

const sql = postgres(url, { max: 1, onnotice: () => {} });
try {
  // Hold one snapshot open: the counts and the dump see exactly the same data.
  await sql.begin('isolation level repeatable read read only', async (tx) => {
    const [{ snap }] = await tx<{ snap: string }[]>`SELECT pg_export_snapshot() AS snap`;
    const counts = await rowCounts(tx);
    await pgTool('pg_dump', url, ['--format=custom', '--compress=6', `--snapshot=${snap}`], { stdoutFile: file });
    const [{ migration }] = await tx<{ migration: string }[]>`SELECT max(name) AS migration FROM schema_migrations`;
    writeFileSync(file.replace(/\.dump$/, '.counts.json'), JSON.stringify({ takenAt: new Date().toISOString(), migration, counts }, null, 2));
    console.log(`backup: ${file} (${(statSync(file).size / 1e6).toFixed(1)} MB, ${Object.keys(counts).length} tables, latest migration ${migration})`);
  });
} finally {
  await sql.end();
}
