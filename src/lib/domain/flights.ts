import type { Q } from '../db';
import { AppError } from '../errors';

export type AirportInfo = { iata: string; city: string; country: string; tz: string; is_hub: boolean };
export type FlightInfo = {
  id: string; flight_no: string; airline: { iata: string; name: string };
  origin_id: string; destination_id: string; origin: AirportInfo; destination: AirportInfo;
  depart_at: Date; arrive_at: Date; cabin: string; baggage_kg: number; base_price: number; seats_left: number;
};

const SQL = `
  SELECT f.id, f.flight_no, al.iata AS al_iata, al.name AS al_name, f.origin_id, f.destination_id,
         o.iata AS o_iata, o.city AS o_city, o.country AS o_country, o.tz AS o_tz, o.is_hub AS o_hub,
         d.iata AS d_iata, d.city AS d_city, d.country AS d_country, d.tz AS d_tz, d.is_hub AS d_hub,
         f.depart_at, f.arrive_at, f.cabin, f.baggage_kg, f.base_price, f.seats_left
  FROM flights f
  JOIN airlines al ON al.id = f.airline_id
  JOIN airports o ON o.id = f.origin_id
  JOIN airports d ON d.id = f.destination_id
  WHERE f.id = ANY($1::uuid[])`;

/** Memuat penerbangan dengan satu kueri. Id tidak ada: 404 NOT_FOUND. */
export async function loadFlights(q: Q, ids: string[]): Promise<Map<string, FlightInfo>> {
  const r = await q.query(SQL, [ids]);
  const out = new Map<string, FlightInfo>();
  for (const x of r.rows) {
    out.set(x.id, {
      id: x.id, flight_no: x.flight_no, airline: { iata: x.al_iata, name: x.al_name },
      origin_id: x.origin_id, destination_id: x.destination_id,
      origin: { iata: x.o_iata, city: x.o_city, country: x.o_country, tz: x.o_tz, is_hub: x.o_hub },
      destination: { iata: x.d_iata, city: x.d_city, country: x.d_country, tz: x.d_tz, is_hub: x.d_hub },
      depart_at: x.depart_at, arrive_at: x.arrive_at, cabin: x.cabin, baggage_kg: x.baggage_kg,
      base_price: x.base_price, seats_left: x.seats_left,
    });
  }
  for (const id of ids) if (!out.has(id)) throw new AppError('NOT_FOUND', 'Penerbangan tidak ditemukan', { flight_id: id });
  return out;
}
