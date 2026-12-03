// Pencarian satu arah: penerbangan langsung + itinerary transit (0-2 persinggahan), dihitung saat pencarian (FR-S12).
import { AppError } from '../errors';
import { isBugActive } from '../bugs';
import { pool } from '../db';
import { now as clockNow } from '../clock';
import { loadFlights, type FlightInfo } from './flights';
import { fxFor, refDate, sweepHolds } from './bookings';
import { validateComposition } from './passengers';
import { computeQuote, convert, localDate, type Counts } from './pricing';
import { dayRangeUtc } from './time';

export type Cabin = 'economy' | 'premium' | 'business';
export type SearchInput = {
  from: string; to: string; date: string; passengers: Counts; cabin: Cabin; currency: string;
  leg: 'outbound' | 'return'; outbound_itinerary?: string[];
  filters?: { max_stops?: number; max_price?: number; airlines?: string[]; depart_between?: [string, string]; baggage?: boolean };
  sort?: 'cheapest' | 'fastest' | 'earliest';
};

const MAX_ITINERARIES = 100;
const bad = (field: string, reason: string) => new AppError('VALIDATION_FAILED', reason, { field, reason });
const ISO = /^\d{4}-\d{2}-\d{2}$/;

// INTENTIONAL-BUG: layover_min_ignored (batas bawah transit di SQL pencarian)
const layoverMin = () => (isBugActive('layover_min_ignored') ? `interval '0 minutes'` : `interval '60 minutes'`);
const LAYOVER_MAX = `interval '480 minutes'`;
// $1 asal, $2 tujuan, $3 kabin, $4 awal hari lokal, $5 awal hari berikutnya, $6 sekarang, $7 kursi, $8 batas awal (pulang) atau null
const DAY = `f1.origin_id = $1 AND f1.cabin = $3 AND f1.depart_at >= $4 AND f1.depart_at < $5 AND f1.depart_at > $6
  AND f1.seats_left >= $7 AND ($8::timestamptz IS NULL OR f1.depart_at >= $8)`;
const queries = () => [
  `SELECT f1.id AS f1 FROM flights f1 WHERE f1.destination_id = $2 AND ${DAY}`,
  `SELECT f1.id AS f1, f2.id AS f2 FROM flights f1
   JOIN airports h1 ON h1.id = f1.destination_id AND h1.is_hub
   JOIN flights f2 ON f2.origin_id = f1.destination_id AND f2.destination_id = $2 AND f2.cabin = $3
     AND f2.depart_at >= f1.arrive_at + ${layoverMin()} AND f2.depart_at <= f1.arrive_at + ${LAYOVER_MAX} AND f2.seats_left >= $7
   WHERE f1.destination_id <> $2 AND ${DAY} AND f2.arrive_at - f1.depart_at <= interval '36 hours'
   ORDER BY f2.arrive_at - f1.depart_at, f1.id, f2.id LIMIT 2000`,
  `SELECT f1.id AS f1, f2.id AS f2, f3.id AS f3 FROM flights f1
   JOIN airports h1 ON h1.id = f1.destination_id AND h1.is_hub
   JOIN flights f2 ON f2.origin_id = f1.destination_id AND f2.cabin = $3
     AND f2.depart_at >= f1.arrive_at + ${layoverMin()} AND f2.depart_at <= f1.arrive_at + ${LAYOVER_MAX} AND f2.seats_left >= $7
   JOIN airports h2 ON h2.id = f2.destination_id AND h2.is_hub
   JOIN flights f3 ON f3.origin_id = f2.destination_id AND f3.destination_id = $2 AND f3.cabin = $3
     AND f3.depart_at >= f2.arrive_at + ${layoverMin()} AND f3.depart_at <= f2.arrive_at + ${LAYOVER_MAX} AND f3.seats_left >= $7
   WHERE f1.destination_id <> $2 AND f2.destination_id <> $1 AND ${DAY} AND f3.arrive_at - f1.depart_at <= interval '36 hours'
   ORDER BY f3.arrive_at - f1.depart_at, f1.id, f2.id, f3.id LIMIT 3000`,
];

async function airport(iata: string, field: string) {
  const r = await pool().query('SELECT id, iata, tz FROM airports WHERE iata = $1', [iata.toUpperCase()]);
  if (!r.rows[0]) throw new AppError('NOT_FOUND', 'Bandara tidak ditemukan', { field });
  return r.rows[0] as { id: string; iata: string; tz: string };
}

/** Batas 100 setelah sortir: itinerary langsung tidak tergeser, sisanya diisi menurut urutan sortir (FR-S13). */
export function capKeepingDirects<T>(sorted: T[], isDirect: (x: T) => boolean, max = MAX_ITINERARIES): T[] {
  if (sorted.length <= max) return sorted;
  const directs = new Set(sorted.filter(isDirect).slice(0, max));
  const others = new Set(sorted.filter((x) => !isDirect(x)).slice(0, max - directs.size));
  return sorted.filter((x) => directs.has(x) || others.has(x));
}

const minutes = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / 60_000);
const left = (n: number) => (n <= 5 ? n : null);

export async function searchFlights(input: SearchInput) {
  const now = await clockNow();
  const { from, to, date, passengers: pax, cabin, filters = {} } = input;
  const sort = input.sort ?? 'cheapest';

  const o = await airport(from, 'from');
  const d = await airport(to, 'to');
  if (o.id === d.id) throw bad('to', 'same_airport');
  if (!ISO.test(date) || new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date) throw bad('date', 'invalid_date');
  if (date < localDate(now, o.tz)) throw bad('date', 'date_in_past');
  validateComposition(pax);
  const fx = await fxFor(pool(), input.currency);

  // Arah pulang: batas awal = tiba segmen terakhir itinerary pergi + 2 jam (UTC), dari data server.
  let notBefore: Date | null = null;
  if (input.leg === 'return') {
    if (!input.outbound_itinerary?.length) throw bad('outbound_itinerary', 'outbound_required');
    const out = await loadFlights(pool(), input.outbound_itinerary);
    const first = out.get(input.outbound_itinerary[0])!, last = out.get(input.outbound_itinerary.at(-1)!)!;
    if (last.destination.iata !== o.iata || first.origin.iata !== d.iata) throw bad('from', 'return_mismatch');
    // INTENTIONAL-BUG: return_before_depart
    if (!isBugActive('return_before_depart')) {
      notBefore = new Date(last.arrive_at.getTime() + 120 * 60_000);
      if (date < localDate(first.depart_at, first.origin.tz)) throw bad('date', 'return_too_early');
    }
  }

  await sweepHolds(now);
  const needed = pax.adult + pax.child;
  const [start, end] = dayRangeUtc(date, o.tz);
  const maxStops = filters.max_stops ?? 2;
  const params = [o.id, d.id, cabin, start, end, now, needed, notBefore];
  const rows = (await Promise.all(queries().slice(0, maxStops + 1).map((q) => pool().query(q, params)))).flatMap((r) => r.rows);
  const chains: string[][] = rows.map((r) => [r.f1, r.f2, r.f3].filter(Boolean));

  const flights = await loadFlights(pool(), [...new Set(chains.flat())]);
  const ref = await refDate(pool(), now);

  const items = chains.map((ids) => {
    const fl = ids.map((id) => flights.get(id)!);
    const q = computeQuote({
      segments: fl.map((f) => ({ base_price: f.base_price, depart_at: f.depart_at, origin_tz: f.origin.tz })),
      counts: pax, fx, refDate: ref,
    });
    // harga mulai dari = tarif + pajak + layanan (tanpa biaya platform dan biaya metode), dikonversi sekali
    const priceFrom = convert(q.breakdown.fare_subtotal + q.breakdown.tax + q.breakdown.service_fee, fx);
    return { fl, priceFrom };
  });

  const [hFrom, hTo] = filters.depart_between ?? [];
  const kept = items.filter(({ fl, priceFrom }) => {
    if (filters.max_price !== undefined && priceFrom > filters.max_price) return false;
    if (filters.airlines?.length && !fl.some((f) => filters.airlines!.includes(f.airline.iata))) return false;
    if (filters.baggage && Math.min(...fl.map((f) => f.baggage_kg)) <= 0) return false;
    if (hFrom && hTo) {
      const hhmm = new Intl.DateTimeFormat('en-GB', { timeZone: o.tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(fl[0].depart_at);
      if (hhmm < hFrom || hhmm > hTo) return false;
    }
    return true;
  });

  const dur = (fl: FlightInfo[]) => fl.at(-1)!.arrive_at.getTime() - fl[0].depart_at.getTime();
  const cmp = (a: (typeof kept)[number], b: (typeof kept)[number]) => {
    const t = (x: typeof a) => x.fl[0].depart_at.getTime();
    const keys: [number, number][] =
      sort === 'fastest' ? [[dur(a.fl), dur(b.fl)], [a.priceFrom, b.priceFrom], [t(a), t(b)]]
      : sort === 'earliest' ? [[t(a), t(b)], [a.priceFrom, b.priceFrom]]
      : [[a.priceFrom, b.priceFrom], [t(a), t(b)]];
    // INTENTIONAL-BUG: sort_price_text
    if (sort === 'cheapest' && isBugActive('sort_price_text')) {
      const [x, y] = [String(a.priceFrom), String(b.priceFrom)];
      if (x !== y) return x < y ? -1 : 1;
    }
    for (const [x, y] of keys) if (x !== y) return x - y;
    return a.fl[0].id < b.fl[0].id ? -1 : a.fl[0].id > b.fl[0].id ? 1 : 0; // tie-break terakhir: id segmen pertama
  };
  kept.sort(cmp);

  const final = capKeepingDirects(kept, (x) => x.fl.length === 1);

  const sched = (await pool().query("SELECT to_char(seed_base_date, 'YYYY-MM-DD') AS f, to_char(seed_base_date + 29, 'YYYY-MM-DD') AS u FROM qa_settings WHERE id = 1")).rows[0];
  return {
    items: final.map(({ fl, priceFrom }) => ({
      flight_ids: fl.map((f) => f.id),
      stops: fl.length - 1,
      segments: fl.map((f) => ({
        flight_id: f.id, flight_no: f.flight_no, airline: f.airline,
        origin: { iata: f.origin.iata, city: f.origin.city, tz: f.origin.tz },
        // INTENTIONAL-BUG: tz_wrong
        destination: { iata: f.destination.iata, city: f.destination.city, tz: isBugActive('tz_wrong') ? f.origin.tz : f.destination.tz },
        depart_at: f.depart_at.toISOString(), arrive_at: f.arrive_at.toISOString(), duration_min: minutes(f.depart_at, f.arrive_at),
        cabin: f.cabin, baggage_kg: f.baggage_kg, seats_left: left(f.seats_left),
      })),
      layovers: fl.slice(1).map((f, i) => ({ airport: { iata: f.origin.iata, city: f.origin.city }, duration_min: minutes(fl[i].arrive_at, f.depart_at) })),
      total_duration_min: minutes(fl[0].depart_at, fl.at(-1)!.arrive_at),
      baggage_kg: Math.min(...fl.map((f) => f.baggage_kg)),
      seats_left: left(Math.min(...fl.map((f) => f.seats_left))),
      price_from: { amount: priceFrom, currency: input.currency },
    })),
    total: final.length,
    schedule_from: sched.f as string,
    schedule_until: sched.u as string,
  };
}

/** Autocomplete bandara: prefix kode, kota, atau nama; kode persis lebih dulu. Maks 10. */
export async function searchAirports(q: string) {
  if (q.trim().length < 2) throw bad('q', 'query_too_short');
  const term = q.trim().toLowerCase();
  const like = term.replace(/[\\%_]/g, '\\$&') + '%';
  const r = await pool().query(
    `SELECT iata, name, city, country FROM airports
     WHERE lower(iata) = $1 OR lower(iata) LIKE $2 OR lower(city) LIKE $2 OR lower(name) LIKE $2
     ORDER BY (lower(iata) = $1) DESC, (lower(iata) LIKE $2) DESC, is_hub DESC, city, iata LIMIT 10`,
    [term, like],
  );
  return { items: r.rows };
}
