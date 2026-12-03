import { AppError } from '../errors';
import { isBugActive } from '../bugs';
import type { FlightInfo } from './flights';

export type ItineraryInput = { trip: 'outbound' | 'return'; flight_ids: string[] };
export type Segment = { trip: 'outbound' | 'return'; position: number; flight: FlightInfo };

const MIN = 60_000;
const bad = (field: string, reason: string, message = reason) =>
  new AppError('VALIDATION_FAILED', message, { field, reason });

/**
 * Aturan itinerary FR-S12 + round-trip FR-S5 (satu fungsi untuk quote dan pesanan).
 * Mengembalikan segmen berurutan di seluruh pesanan (position 1..6).
 */
export function validateItineraries(its: ItineraryInput[], flights: Map<string, FlightInfo>, now: Date): Segment[] {
  if (its.length < 1 || its.length > 2) throw bad('itineraries', 'invalid_trips');
  if (its[0].trip !== 'outbound' || (its[1] && its[1].trip !== 'return')) throw bad('itineraries', 'invalid_trips');
  if (its.reduce((n, i) => n + i.flight_ids.length, 0) > 6) throw bad('itineraries', 'too_many_segments');

  const segments: Segment[] = [];
  its.forEach((it, idx) => {
    const field = `itineraries[${idx}].flight_ids`;
    if (it.flight_ids.length < 1 || it.flight_ids.length > 3) throw bad(field, 'too_many_segments');
    const fl = it.flight_ids.map((id) => flights.get(id)!);
    const airports = new Set([fl[0].origin.iata]);
    fl.forEach((f, i) => {
      if (i > 0) {
        const prev = fl[i - 1];
        if (prev.destination_id !== f.origin_id) throw bad(field, 'broken_chain');
        if (!prev.destination.is_hub) throw bad(field, 'not_hub');
        const layover = f.depart_at.getTime() - prev.arrive_at.getTime();
        // INTENTIONAL-BUG: layover_min_ignored
        if (layover < 60 * MIN && !isBugActive('layover_min_ignored')) throw bad(field, 'layover_too_short');
        if (layover > 480 * MIN) throw bad(field, 'layover_too_long');
        if (f.cabin !== prev.cabin) throw bad(field, 'cabin_mismatch');
      }
      airports.add(f.destination.iata);
    });
    if (airports.size !== fl.length + 1) throw bad(field, 'repeated_airport');
    if (fl[fl.length - 1].arrive_at.getTime() - fl[0].depart_at.getTime() > 36 * 60 * MIN) throw bad(field, 'duration_exceeded');
    if (fl[0].depart_at.getTime() <= now.getTime()) throw bad(field, 'already_departed');
    fl.forEach((flight) => segments.push({ trip: it.trip, position: segments.length + 1, flight }));
  });

  if (its.length === 2) {
    const outLast = segments.filter((s) => s.trip === 'outbound').at(-1)!.flight;
    const retFirst = segments.find((s) => s.trip === 'return')!.flight;
    const retLast = segments.filter((s) => s.trip === 'return').at(-1)!.flight;
    const outFirst = segments[0].flight;
    if (retFirst.origin_id !== outLast.destination_id || retLast.destination_id !== outFirst.origin_id)
      throw bad('itineraries[1].flight_ids', 'return_mismatch');
    // INTENTIONAL-BUG: return_before_depart
    if (retFirst.depart_at.getTime() < outLast.arrive_at.getTime() + 120 * MIN && !isBugActive('return_before_depart')) throw bad('itineraries[1].flight_ids', 'return_too_early');
  }
  return segments;
}

export const layoverMinutes = (segments: Segment[]): (number | null)[] =>
  segments.map((s, i) =>
    i > 0 && segments[i - 1].trip === s.trip
      ? Math.round((s.flight.depart_at.getTime() - segments[i - 1].flight.arrive_at.getTime()) / MIN)
      : null,
  );

/** Internasional = negara asal segmen pertama beda dari negara tujuan akhir arah pergi. */
export function isInternational(segments: Segment[]): boolean {
  const out = segments.filter((s) => s.trip === 'outbound');
  return out[0].flight.origin.country !== out.at(-1)!.flight.destination.country;
}
