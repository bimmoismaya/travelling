import type pg from 'pg';
import argon2 from 'argon2';
import { FX, generate } from './generate';

const TRUNCATE = `TRUNCATE booking_status_history, audit_logs, payments, passengers, booking_segments,
  bookings, flights, airlines, airports, fx_rates, users`;

/** Membangkitkan ulang data referensi dari (seed, baseDate). Panggil dalam transaksi. */
export async function seedReference(c: pg.PoolClient, seed: number, baseDate: string) {
  await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('seed:reference', 0))`);
  await c.query(TRUNCATE);
  const { airports, airlines, flights } = generate(seed, baseDate);

  await c.query(
    `INSERT INTO airports (id, iata, name, city, country, tz, is_hub)
     SELECT * FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::bool[])`,
    [airports.map((a) => a.id), airports.map((a) => a.iata), airports.map((a) => a.name), airports.map((a) => a.city),
      airports.map((a) => a.country), airports.map((a) => a.tz), airports.map((a) => a.is_hub)],
  );
  await c.query(
    `INSERT INTO airlines (id, iata, name) SELECT * FROM unnest($1::uuid[], $2::text[], $3::text[])`,
    [airlines.map((a) => a.id), airlines.map((a) => a.iata), airlines.map((a) => a.name)],
  );
  for (let i = 0; i < flights.length; i += 5000) {
    const f = flights.slice(i, i + 5000);
    await c.query(
      `INSERT INTO flights (id, airline_id, flight_no, origin_id, destination_id, depart_at, arrive_at, cabin,
                            base_price, baggage_kg, seats_total, seats_left)
       SELECT *, s FROM unnest($1::uuid[], $2::uuid[], $3::text[], $4::uuid[], $5::uuid[], $6::timestamptz[],
         $7::timestamptz[], $8::cabin_class[], $9::bigint[], $10::int[], $11::int[]) AS t(a,b,c,d,e,f,g,h,i,j,s)`,
      [f.map((x) => x.id), f.map((x) => x.airline_id), f.map((x) => x.flight_no), f.map((x) => x.origin_id),
        f.map((x) => x.destination_id), f.map((x) => x.depart_at), f.map((x) => x.arrive_at), f.map((x) => x.cabin),
        f.map((x) => x.base_price), f.map((x) => x.baggage_kg), f.map((x) => x.seats_total)],
    );
  }
  for (const [quote, rate, minor] of FX) {
    await c.query('INSERT INTO fx_rates (quote, rate, minor_units) VALUES ($1, $2, $3)', [quote, rate, minor]);
  }
  const hash = await argon2.hash('Test1234!');
  for (const [email, name, role] of [['user@test.local', 'User Uji', 'user'], ['admin@test.local', 'Admin Uji', 'admin']]) {
    await c.query(
      'INSERT INTO users (email, password_hash, name, role, is_seed) VALUES ($1, $2, $3, $4, true)',
      [email, hash, name, role],
    );
  }
  await c.query('UPDATE qa_settings SET seed_base_date = $1 WHERE id = 1', [baseDate]);
  return { airports: airports.length, airlines: airlines.length, flights: flights.length };
}
