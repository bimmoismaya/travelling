import { pool, type Q } from './db';

/**
 * Satu-satunya sumber waktu logika bisnis: jam sistem + time_offset_minutes.
 * Dibaca dari DB tiap panggilan (tanpa cache memori). Teruskan hasilnya sebagai parameter SQL.
 */
export async function now(q: Q = pool()): Promise<Date> {
  const r = await q.query<{ m: number }>('SELECT time_offset_minutes AS m FROM qa_settings WHERE id = 1');
  return new Date(Date.now() + (r.rows[0]?.m ?? 0) * 60_000);
}
