import { randomUUID } from 'node:crypto';
import { seedReference } from '../db/seed';
import { pool, tx } from '../src/lib/db';
import { createBooking, quote, setPassengers, type Ctx } from '../src/lib/domain/bookings';

export const today = () => new Date().toISOString().slice(0, 10);

/** Seed dengan tanggal acuan hari ini (penerbangan harus di masa depan). Lewati bila sudah. */
export async function ensureSeed() {
  const r = await pool().query("SELECT to_char(seed_base_date, 'YYYY-MM-DD') AS d FROM qa_settings WHERE id = 1");
  if (r.rows[0].d !== today()) await tx((c) => seedReference(c, 42, today()));
}

/** Bersihkan data transaksi dan pulihkan kursi + jam. */
export async function clean() {
  limited.clear();
  await pool().query(
    'TRUNCATE booking_status_history, audit_logs, payments, passengers, booking_segments, bookings',
  );
  await pool().query('UPDATE flights SET seats_left = seats_total WHERE seats_left <> seats_total');
  await pool().query('UPDATE qa_settings SET time_offset_minutes = 0 WHERE id = 1');
}

export const setOffset = (min: number) => pool().query('UPDATE qa_settings SET time_offset_minutes = $1 WHERE id = 1', [min]);
export const guest = (): Ctx => ({ userId: null, accessIds: [], guestId: randomUUID() });
export async function seedUser(): Promise<Ctx> {
  const id = (await pool().query("SELECT id FROM users WHERE email = 'user@test.local'")).rows[0].id;
  return { userId: id, accessIds: [], guestId: null };
}
/** Pemilik yang mengakses pesanan lewat booking_access. */
export const withAccess = (c: Ctx, id: string): Ctx => ({ ...c, accessIds: [...c.accessIds, id] });

/** Rantai penerbangan economy via hub: [f1, f2], berangkat >= 3 hari lagi. n = indeks rantai (unik). */
export async function chains(n: number): Promise<string[][]> {
  const from = new Date(Date.now() + 3 * 86_400_000);
  const r = await pool().query(
    `SELECT f1.id AS a, f2.id AS b FROM flights f1
     JOIN airports h ON h.id = f1.destination_id AND h.is_hub
     JOIN flights f2 ON f2.origin_id = f1.destination_id AND f2.cabin = f1.cabin
       AND f2.depart_at BETWEEN f1.arrive_at + interval '60 min' AND f1.arrive_at + interval '480 min'
       AND f2.destination_id <> f1.origin_id
     WHERE f1.cabin = 'economy' AND f1.depart_at > $1
     ORDER BY f1.depart_at, f1.id LIMIT $2`,
    [from, n],
  );
  return r.rows.map((x) => [x.a, x.b]);
}

export async function directs(n: number): Promise<string[]> {
  const r = await pool().query(
    `SELECT id FROM flights WHERE cabin = 'economy' AND depart_at > $1 ORDER BY depart_at, id LIMIT $2`,
    [new Date(Date.now() + 3 * 86_400_000), n],
  );
  return r.rows.map((x) => x.id);
}

export type Counts = { adult: number; child: number; infant: number };
export const ONE: Counts = { adult: 1, child: 0, infant: 0 };

export async function book(ids: string[], ctx: Ctx, passengers: Counts = ONE, currency = 'USD') {
  const q = await quote({ itineraries: [{ trip: 'outbound', flight_ids: ids }], passengers, currency });
  return createBooking({ itineraries: [{ trip: 'outbound', flight_ids: ids }], passengers, currency, quoted_total: q.total }, ctx);
}

export function paxFor(counts: Counts) {
  const mk = (type: 'adult' | 'child' | 'infant', dob: string, i: number) => ({
    type, first_name: `Nama${'abcdefghi'[i]}`, last_name: 'Uji', dob, nationality: 'ID',
    passport: { number: `X12345${i}0`, expires: '2045-01-01', country: 'ID' },
  });
  const infantDob = new Date(Date.now() - 100 * 86_400_000).toISOString().slice(0, 10);
  let i = 0;
  return [
    ...Array.from({ length: counts.adult }, () => mk('adult', '1990-05-12', i++)),
    ...Array.from({ length: counts.child }, () => mk('child', '2018-01-01', i++)),
    ...Array.from({ length: counts.infant }, () => mk('infant', infantDob, i++)),
  ];
}

export const contact = { email: 'tester@example.com', phone: '+628123456789' };
export const fillPassengers = (id: string, ctx: Ctx, counts: Counts = ONE) =>
  setPassengers(id, { contact, passengers: paxFor(counts) }, ctx);

export const seats = async (id: string) => (await pool().query('SELECT seats_left FROM flights WHERE id = $1', [id])).rows[0].seats_left as number;
export const count = async (table: string, where = 'true') => (await pool().query(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`)).rows[0].n as number;
export const code = async (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code ?? String(e));

const limited = new Set<string>();
/** Kurangi sisa kursi secara buatan (setup tes). Penerbangan ini dikecualikan dari invarian sampai clean(). */
export async function limitSeats(id: string, left: number) {
  limited.add(id);
  await pool().query('UPDATE flights SET seats_left = $2 WHERE id = $1', [id, left]);
}

/** Invarian kursi (DATABASE 5.9): penerbangan yang kursi tertahannya tidak sama dengan jumlah kursi di pesanan aktif. Harus kosong. */
export async function seatViolations() {
  const rows = (
    await pool().query(
      `SELECT f.id, f.seats_total - f.seats_left AS held_in_flight,
              coalesce(sum(s.seats) FILTER (WHERE b.status IN ('PENDING','TICKETED','REFUND_REQUESTED')), 0)::int AS held_in_bookings
       FROM flights f
       LEFT JOIN booking_segments s ON s.flight_id = f.id
       LEFT JOIN bookings b ON b.id = s.booking_id
       GROUP BY f.id
       HAVING f.seats_total - f.seats_left
           <> coalesce(sum(s.seats) FILTER (WHERE b.status IN ('PENDING','TICKETED','REFUND_REQUESTED')), 0)`,
    )
  ).rows;
  return rows.filter((r) => !limited.has(r.id));
}
