import type { Q } from './db';

/** lockKey(scope, id) = hashtextextended(scope || ':' || id, 0). Satu-satunya rumus kunci advisory. */
export const LOCK_KEY_SQL = `hashtextextended($1::text || ':' || $2::text, 0)`;

export async function advisoryLock(c: Q, scope: string, id: string): Promise<void> {
  await c.query(`SELECT pg_advisory_xact_lock(${LOCK_KEY_SQL})`, [scope, id]);
}
