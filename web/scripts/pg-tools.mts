// Runs pg_dump / pg_restore for the backup scripts, either installed locally or inside a Docker container
// (set PG_DOCKER=<container name>, e.g. iscon-db-1 for the local dev database). Shared by backup.mts and restore-check.mts.
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';

/** Connection arguments for a URL: --dbname=URL natively; -U/-d over the container's local socket in Docker mode. */
function connArgs(url: string) {
  if (!process.env.PG_DOCKER) return { args: [`--dbname=${url}`], env: {} };
  const u = new URL(url);
  return { args: ['-U', decodeURIComponent(u.username), '-d', u.pathname.slice(1)], env: { PGPASSWORD: decodeURIComponent(u.password) } };
}

/** Runs a Postgres client tool against `url`; optional file for stdin or stdout. Rejects on a non-zero exit. */
export function pgTool(tool: 'pg_dump' | 'pg_restore', url: string, args: string[], io: { stdoutFile?: string; stdinFile?: string } = {}) {
  const c = connArgs(url);
  const [cmd, argv] = process.env.PG_DOCKER
    ? ['docker', ['exec', '-i', ...Object.entries(c.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), process.env.PG_DOCKER, tool, ...c.args, ...args]]
    : [tool, [...c.args, ...args]];
  return new Promise<void>((resolve, reject) => {
    const p = spawn(cmd, argv, { stdio: [io.stdinFile ? 'pipe' : 'ignore', io.stdoutFile ? 'pipe' : 'inherit', 'inherit'] });
    if (io.stdoutFile) p.stdout!.pipe(createWriteStream(io.stdoutFile));
    if (io.stdinFile) createReadStream(io.stdinFile).pipe(p.stdin!);
    p.on('error', (e) => reject(new Error(`${tool} could not start (${e.message}). Install the PostgreSQL client tools or set PG_DOCKER.`)));
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${tool} exited with code ${code}`))));
  });
}

/** Exact row count of every table in schema public. */
export async function rowCounts(sql: import('postgres').Sql | import('postgres').TransactionSql) {
  const tables = await sql<{ t: string }[]>`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`;
  const out: Record<string, number> = {};
  for (const { t } of tables) out[t] = (await sql.unsafe(`SELECT count(*)::int AS n FROM public."${t.replaceAll('"', '""')}"`))[0].n;
  return out;
}
