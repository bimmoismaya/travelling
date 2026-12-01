import type pg from 'pg';
import { z } from 'zod';
import { seedReference } from '../../db/seed';
import { AppError, requireQaMode } from './errors';
import { hashPassword, requireAdmin } from './auth';
import { now } from './clock';
import { pool, tx, type Q } from './db';
import { seedEnv } from './env';
import { WINDOW_DAYS } from '../../db/seed/generate';

/** Semua /qa/*: QA_MODE mati = 404 (untuk semua peran), lalu 401 tanpa sesi, 403 bukan admin. */
export async function requireQaAdmin(req: Request) {
  requireQaMode();
  await requireAdmin(req);
}

export const chaosSchema = z.object({
  latency_ms: z.number().int().min(0).max(10000),
  error_rate: z.number().min(0).max(1),
  price_drift_pct: z.number().min(-50).max(100),
}).partial();

export async function getChaos(q: Q = pool()) {
  const r = (await q.query('SELECT latency_ms, error_rate::float AS error_rate, price_drift_pct::float AS price_drift_pct FROM qa_settings WHERE id = 1')).rows[0];
  return r as { latency_ms: number; error_rate: number; price_drift_pct: number };
}

export async function setChaos(patch: z.infer<typeof chaosSchema>) {
  const c = { ...(await getChaos()), ...patch };
  await pool().query(
    'UPDATE qa_settings SET latency_ms = $1, error_rate = $2, price_drift_pct = $3, updated_at = now() WHERE id = 1',
    [c.latency_ms, c.error_rate, c.price_drift_pct],
  );
  return c;
}

const SEED_ACCOUNTS: [string, string, string][] = [['user@test.local', 'User Uji', 'user'], ['admin@test.local', 'Admin Uji', 'admin']];

/** Hapus data transaksi + user non-seed, pulihkan akun seed dan kursi, offset 0, naikkan epoch. Chaos tidak disentuh. */
export async function resetData(c: pg.PoolClient) {
  await c.query('TRUNCATE booking_status_history, audit_logs, payments, passengers, booking_segments, bookings');
  await c.query('DELETE FROM users WHERE NOT is_seed');
  const hash = await hashPassword('Test1234!');
  for (const [email, name, role] of SEED_ACCOUNTS) {
    await c.query(
      `UPDATE users SET password_hash = $2, name = $3, role = $4, locale = 'id', currency = 'IDR', updated_at = now()
       WHERE lower(email) = $1 AND is_seed`,
      [email, hash, name, role],
    );
  }
  await c.query('UPDATE flights SET seats_left = seats_total WHERE seats_left <> seats_total');
  await c.query('UPDATE qa_settings SET time_offset_minutes = 0, session_epoch = session_epoch + 1, updated_at = now() WHERE id = 1');
}

export const reset = () => tx(resetData);

export async function seed() {
  const env = seedEnv();
  return tx(async (c) => {
    await resetData(c);
    const r = await seedReference(c, env.SEED, env.SEED_BASE_DATE);
    const d = (await c.query("SELECT to_char(seed_base_date, 'YYYY-MM-DD') AS f, to_char(seed_base_date + $1::int - 1, 'YYYY-MM-DD') AS u FROM qa_settings WHERE id = 1", [WINDOW_DAYS])).rows[0];
    return { ...r, fx_rates: (await c.query('SELECT count(*)::int AS n FROM fx_rates')).rows[0].n, seed_base_date: d.f, schedule_from: d.f, schedule_until: d.u };
  });
}

export async function advanceTime(minutes: number) {
  const r = await pool().query('UPDATE qa_settings SET time_offset_minutes = time_offset_minutes + $1, updated_at = now() WHERE id = 1 RETURNING time_offset_minutes', [minutes]);
  return { time_offset_minutes: r.rows[0].time_offset_minutes as number, now: (await now()).toISOString() };
}
