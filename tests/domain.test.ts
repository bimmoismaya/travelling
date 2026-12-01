import { describe, expect, it } from 'vitest';
import { validateItineraries, isInternational, layoverMinutes } from '../src/lib/domain/itinerary';
import { validateComposition, validatePassengers, validateContact, ageOn, type PassengerInput } from '../src/lib/domain/passengers';
import type { FlightInfo, AirportInfo } from '../src/lib/domain/flights';

const ap = (iata: string, hub = true, country = 'XX'): AirportInfo => ({ iata, city: iata, country, tz: 'UTC', is_hub: hub });
const NOW = new Date('2026-12-01T00:00:00Z');
const t = (h: number) => new Date(NOW.getTime() + h * 3_600_000);
let n = 0;
const fl = (from: AirportInfo, to: AirportInfo, dep: number, arr: number, cabin = 'economy'): FlightInfo => ({
  id: `f${++n}`, flight_no: 'XX1', airline: { iata: 'XX', name: 'X' }, origin_id: from.iata, destination_id: to.iata,
  origin: from, destination: to, depart_at: t(dep), arrive_at: t(arr), cabin, baggage_kg: 20, base_price: 10000, seats_left: 9,
});
const run = (its: [string, FlightInfo[]][], extra: FlightInfo[] = []) => {
  const all = new Map([...its.flatMap(([, f]) => f), ...extra].map((f) => [f.id, f]));
  const inputs = its.map(([trip, f]) => ({ trip: trip as 'outbound' | 'return', flight_ids: f.map((x) => x.id) }));
  return () => validateItineraries(inputs, all, NOW);
};
const reason = (fn: () => unknown) => {
  try { fn(); } catch (e) { return (e as { details: { reason: string } }).details.reason; }
  return 'ok';
};
const [A, B, C, D] = [ap('AAA', false, 'ID'), ap('BBB'), ap('CCC'), ap('DDD', false, 'SG')];

describe('aturan transit (FR-S12, AC-16)', () => {
  it('batas transit 59/60/480/481 menit', () => {
    const mk = (gapMin: number) => run([['outbound', [fl(A, B, 10, 12), fl(B, D, 12 + gapMin / 60, 20 + gapMin / 60)]]]);
    expect([59, 60, 480, 481].map((g) => reason(mk(g)))).toEqual(['layover_too_short', 'ok', 'ok', 'layover_too_long']);
  });
  it('persinggahan harus hub, rantai harus tersambung, kabin sama, bandara tidak berulang', () => {
    expect(reason(run([['outbound', [fl(A, D, 10, 12), fl(D, B, 14, 16)]]]))).toBe('not_hub');
    expect(reason(run([['outbound', [fl(A, B, 10, 12), fl(C, D, 14, 16)]]]))).toBe('broken_chain');
    expect(reason(run([['outbound', [fl(A, B, 10, 12), fl(B, D, 14, 16, 'business')]]]))).toBe('cabin_mismatch');
    expect(reason(run([['outbound', [fl(B, C, 10, 12), fl(C, B, 14, 16)]]]))).toBe('repeated_airport');
  });
  it('durasi total maksimal 36 jam, maksimal 3 segmen per arah, 6 per pesanan', () => {
    expect(reason(run([['outbound', [fl(A, B, 10, 20), fl(B, C, 26, 30), fl(C, D, 36, 47)]]]))).toBe('duration_exceeded');
    expect(reason(run([['outbound', [fl(A, B, 10, 11), fl(B, C, 13, 14), fl(C, ap('EEE'), 16, 17), fl(ap('EEE'), D, 19, 20)]]]))).toBe('too_many_segments');
  });
  it('sudah berangkat ditolak', () => {
    expect(reason(run([['outbound', [fl(A, B, -1, 2)]]]))).toBe('already_departed');
  });
  it('round-trip: jeda minimal 2 jam, arah harus berbalik', () => {
    const out = fl(A, B, 10, 12);
    expect(reason(run([['outbound', [out]], ['return', [fl(B, A, 13.9, 16)]]]))).toBe('return_too_early');
    expect(reason(run([['outbound', [out]], ['return', [fl(B, A, 14, 16)]]]))).toBe('ok');
    expect(reason(run([['outbound', [out]], ['return', [fl(B, C, 20, 22)]]]))).toBe('return_mismatch');
  });
  it('layover_min, posisi, dan internasional', () => {
    const segs = run([['outbound', [fl(A, B, 10, 12), fl(B, D, 14, 20)]]])();
    expect(segs.map((s) => s.position)).toEqual([1, 2]);
    expect(layoverMinutes(segs)).toEqual([null, 120]);
    expect(isInternational(segs)).toBe(true);
  });
});

describe('validasi penumpang', () => {
  const ctx = { counts: { adult: 1, child: 1, infant: 1 }, isInternational: true, now: NOW, lastDepartDate: '2026-12-10', lastArriveDate: '2026-12-10' };
  const base = (o: Partial<PassengerInput> = {}): PassengerInput[] => [
    { type: 'adult', first_name: "O'Neil", last_name: 'Ann-Marie', dob: '1990-05-12', nationality: 'id', passport: { number: 'X1234567', expires: '2030-01-01', country: 'ID' }, ...o },
    { type: 'child', first_name: 'Budi', last_name: 'S', dob: '2020-01-01', nationality: 'ID', passport: { number: 'X1234568', expires: '2030-01-01', country: 'ID' } },
    { type: 'infant', first_name: 'Bayi', last_name: 'S', dob: '2025-06-01', nationality: 'ID', passport: { number: 'X1234569', expires: '2030-01-01', country: 'ID' } },
  ];
  const err = (list: PassengerInput[], c = ctx) => reason(() => validatePassengers(list, c));
  it('data sah diterima dan negara dinormalkan', () => {
    expect(validatePassengers(base(), ctx)[0].nationality).toBe('ID');
  });
  it('batas usia pada tanggal keberangkatan segmen terakhir', () => {
    expect(ageOn('2014-12-11', '2026-12-10')).toBe(11);
    expect(ageOn('2014-12-10', '2026-12-10')).toBe(12);
    expect(err(base({ dob: '2014-12-10' }))).toBe('ok');
    expect(err(base({ dob: '2014-12-11' }))).toBe('age_mismatch'); // 11 th bukan dewasa
    expect(err(base({ dob: '2999-01-01' }))).toBe('dob_in_future');
    const kids = base(); kids[2].dob = '2024-12-10'; // tepat 2 th: bukan bayi
    expect(err(kids)).toBe('age_mismatch');
  });
  it('nama, paspor internasional, masa berlaku 6 bulan', () => {
    expect(err(base({ first_name: 'Bud1' }))).toBe('invalid_name');
    expect(err(base({ first_name: '' }))).toBe('invalid_name');
    expect(err(base({ passport: null }))).toBe('passport_required');
    expect(err(base({ passport: { number: 'AB12', expires: '2030-01-01', country: 'ID' } }))).toBe('invalid_passport_number');
    expect(err(base({ passport: { number: 'X1234567', expires: '2027-06-09', country: 'ID' } }))).toBe('passport_expiring');
    expect(err(base({ passport: { number: 'X1234567', expires: '2027-06-10', country: 'ID' } }))).toBe('ok');
    expect(err(base({ passport: null }), { ...ctx, isInternational: false })).toBe('ok');
  });
  it('komposisi harus sama dengan pesanan', () => {
    expect(err(base().slice(0, 2))).toBe('composition_mismatch');
  });
  it('komposisi: minimal 1 dewasa, bayi <= dewasa, total <= 9', () => {
    const r = (a: number, c: number, i: number) => reason(() => validateComposition({ adult: a, child: c, infant: i }));
    expect([r(0, 1, 0), r(1, 0, 2), r(5, 4, 1), r(5, 4, 0), r(1, 0, 1)]).toEqual(['no_adult', 'infant_exceeds_adult', 'too_many_passengers', 'ok', 'ok']);
  });
  it('kontak: email dan telepon', () => {
    const c = (email: string, phone: string) => reason(() => validateContact({ email, phone }));
    expect([c('a@b.co', '+628123456789'), c('a@b', '08123456789'), c('a@b.co', '1234567'), c('a@b.co', '1234567890123456'), c('x'.repeat(250) + '@b.co', '08123456789')]).toEqual(['ok', 'invalid_email', 'invalid_phone', 'invalid_phone', 'invalid_email']);
  });
});
