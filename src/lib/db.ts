import pg from 'pg';
import { loadEnv } from './env';

// Pool >= 10; lock_timeout mencegah menunggu kunci tanpa batas.
const g = globalThis as unknown as { __pool?: pg.Pool };

export function pool(): pg.Pool {
  g.__pool ??= new pg.Pool({
    connectionString: loadEnv().DATABASE_URL,
    max: 10,
    options: '-c lock_timeout=5000',
  });
  return g.__pool;
}

export type Q = Pick<pg.Pool, 'query'>;

/** Transaksi dengan ulang penuh saat deadlock (40P01) atau serialization failure. */
export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>, retries = 3): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const c = await pool().connect();
    try {
      await c.query('BEGIN');
      const out = await fn(c);
      await c.query('COMMIT');
      return out;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      const code = (e as { code?: string }).code;
      if ((code === '40P01' || code === '40001') && attempt < retries) continue;
      throw e;
    } finally {
      c.release();
    }
  }
}
