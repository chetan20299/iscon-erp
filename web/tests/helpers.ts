import postgres from 'postgres';
import { appDb, platformDb } from '../src/lib/db';

export const owner = postgres(process.env.DATABASE_URL_OWNER!, { max: 1, onnotice: () => {} });

const ROLLBACK = Symbol('rollback');
/** Runs fn and always rolls back, so tests leave the database unchanged. */
export async function rolledBack(fn: () => Promise<unknown>) {
  try { await fn(); throw ROLLBACK; } catch (e) { if (e !== ROLLBACK) throw e; }
}

export async function demoIds() {
  const rows = await owner`
    SELECT u.email, u.id AS user_id, m.tenant_id FROM users u JOIN memberships m ON m.user_id = u.id
    WHERE u.email IN ('owner@iscon.local', 'owner@chai.local', 'cart1@iscon.local')`;
  const by = (e: string) => { const r = rows.find((x) => x.email === e); if (!r) throw new Error(`run npm run db:seed (${e} missing)`); return r; };
  const iscon = by('owner@iscon.local'), chai = by('owner@chai.local'), cart = by('cart1@iscon.local');
  return {
    iscon: { tenantId: iscon.tenant_id as string, userId: iscon.user_id as string },
    chai: { tenantId: chai.tenant_id as string, userId: chai.user_id as string },
    isconCart: { tenantId: cart.tenant_id as string, userId: cart.user_id as string },
  };
}

export async function closeAll() {
  await Promise.all([appDb().end(), platformDb().end(), owner.end()]);
}
