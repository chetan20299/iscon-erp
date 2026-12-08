// Database access. Every query runs inside a transaction that carries the request context
// (app.tenant_id / app.user_id), which Row Level Security and the audit trigger read.
import postgres from 'postgres';

export type Sql = postgres.Sql;
export type Tx = postgres.TransactionSql;

function makePool(envName: string): Sql {
  const url = process.env[envName];
  if (!url) throw new Error(`${envName} is not set`);
  return postgres(url, {
    max: Number(process.env.DB_POOL_MAX ?? 5),
    prepare: process.env.DB_PREPARE !== 'false', // false for transaction-mode poolers
    idle_timeout: 20,
    onnotice: () => {},
  });
}

// Reuse pools across hot reloads in development.
const g = globalThis as unknown as { __erpApp?: Sql; __erpPlatform?: Sql };
export const appDb = () => (g.__erpApp ??= makePool('DATABASE_URL_APP'));
export const platformDb = () => (g.__erpPlatform ??= makePool('DATABASE_URL_PLATFORM'));

async function run<T>(db: Sql, tenantId: string | null, userId: string | null, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return (await db.begin(async (tx) => {
    await tx`SELECT set_config('app.tenant_id', ${tenantId ?? ''}, true), set_config('app.user_id', ${userId ?? ''}, true)`;
    return fn(tx);
  })) as T;
}

/** Tenant-scoped work. RLS restricts every table to this tenant. */
export const withTenant = <T>(ctx: { tenantId: string; userId: string }, fn: (tx: Tx) => Promise<T>) =>
  run(appDb(), ctx.tenantId, ctx.userId, fn);

/** Signed-in user without a chosen tenant (tenant picker, profile). */
export const withUser = <T>(userId: string | null, fn: (tx: Tx) => Promise<T>) => run(appDb(), null, userId, fn);

/** Super Admin work across tenants. Call only after verifying users.is_platform_admin. */
export const withPlatform = <T>(userId: string | null, fn: (tx: Tx) => Promise<T>) => run(platformDb(), null, userId, fn);

/** Round trip of `SELECT 1` on the app pool, in ms. Throws when the database does not answer within `timeoutMs`. */
export async function dbLatencyMs(timeoutMs = 5000): Promise<number> {
  const started = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([appDb()`SELECT 1`, new Promise((_, no) => { timer = setTimeout(() => no(new Error(`db timeout after ${timeoutMs / 1000} s`)), timeoutMs); })]);
  } finally { clearTimeout(timer); }
  return Math.round(performance.now() - started);
}
