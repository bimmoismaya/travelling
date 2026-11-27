import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pool } from '../src/lib/db';

/** Menjalankan db/migrations/*.sql berurutan, sekali tiap berkas. */
export async function migrate(): Promise<string[]> {
  const c = await pool().connect();
  const ran: string[] = [];
  try {
    await c.query(`SELECT pg_advisory_lock(hashtextextended('migrate', 0))`);
    await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)');
    const done = new Set((await c.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    const dir = join(process.cwd(), 'db/migrations');
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
      if (done.has(f)) continue;
      await c.query('BEGIN');
      try {
        await c.query(readFileSync(join(dir, f), 'utf8'));
        await c.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
        await c.query('COMMIT');
        ran.push(f);
      } catch (e) {
        await c.query('ROLLBACK');
        throw e;
      }
    }
  } finally {
    await c.query(`SELECT pg_advisory_unlock(hashtextextended('migrate', 0))`).catch(() => {});
    c.release();
  }
  return ran;
}
