import type pg from 'pg';
import { FX, generate } from './generate';

/**
 * Perpanjang jadwal penerbangan secara rolling (dipanggil tiap hari lewat
 * cron). Beda dengan seedReference (db:seed) yang TRUNCATE semua data:
 * fungsi ini CUMA menambah baris baru (ON CONFLICT DO NOTHING), tidak
 * pernah menghapus booking/user/payment yang sudah ada.
 *
 * Aman dipanggil berkali-kali (idempotent): airports/airlines/flights
 * punya id deterministik dari uuidOf(seed, kind, key), jadi hari yang
 * sudah pernah di-generate sebelumnya otomatis di-skip oleh ON CONFLICT,
 * dan window 30 hari ke depan (dari "hari ini" saat dipanggil) otomatis
 * bergeser maju setiap hari dijalankan.
 */
export async function refreshSchedule(c: pg.PoolClient, seed: number, today: string) {
  await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('refresh-schedule', 0))`);
  const { airports, airlines, flights } = generate(seed, today);

  await c.query(
    `INSERT INTO airports (id, iata, name, city, country, tz, is_hub)
     SELECT * FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::bool[])
     ON CONFLICT (id) DO NOTHING`,
    [airports.map((a) => a.id), airports.map((a) => a.iata), airports.map((a) => a.name), airports.map((a) => a.city),
      airports.map((a) => a.country), airports.map((a) => a.tz), airports.map((a) => a.is_hub)],
  );
  await c.query(
    `INSERT INTO airlines (id, iata, name) SELECT * FROM unnest($1::uuid[], $2::text[], $3::text[])
     ON CONFLICT (id) DO NOTHING`,
    [airlines.map((a) => a.id), airlines.map((a) => a.iata), airlines.map((a) => a.name)],
  );
  let inserted = 0;
  for (let i = 0; i < flights.length; i += 5000) {
    const f = flights.slice(i, i + 5000);
    const r = await c.query(
      `INSERT INTO flights (id, airline_id, flight_no, origin_id, destination_id, depart_at, arrive_at, cabin,
                            base_price, baggage_kg, seats_total, seats_left)
       SELECT *, s FROM unnest($1::uuid[], $2::uuid[], $3::text[], $4::uuid[], $5::uuid[], $6::timestamptz[],
         $7::timestamptz[], $8::cabin_class[], $9::bigint[], $10::int[], $11::int[]) AS t(a,b,c,d,e,f,g,h,i,j,s)
       ON CONFLICT (id) DO NOTHING`,
      [f.map((x) => x.id), f.map((x) => x.airline_id), f.map((x) => x.flight_no), f.map((x) => x.origin_id),
        f.map((x) => x.destination_id), f.map((x) => x.depart_at), f.map((x) => x.arrive_at), f.map((x) => x.cabin),
        f.map((x) => x.base_price), f.map((x) => x.baggage_kg), f.map((x) => x.seats_total)],
    );
    inserted += r.rowCount ?? 0;
  }
  for (const [quote, rate, minor] of FX) {
    await c.query('INSERT INTO fx_rates (quote, rate, minor_units) VALUES ($1, $2, $3) ON CONFLICT (quote) DO NOTHING', [quote, rate, minor]);
  }
  return { airports: airports.length, airlines: airlines.length, flightsGenerated: flights.length, flightsInserted: inserted };
}
