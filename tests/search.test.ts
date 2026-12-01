import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/lib/db';
import { capKeepingDirects, searchAirports, searchFlights, type SearchInput } from '../src/lib/domain/search';
import { validateItineraries } from '../src/lib/domain/itinerary';
import { loadFlights } from '../src/lib/domain/flights';
import { quote } from '../src/lib/domain/bookings';
import { now } from '../src/lib/clock';
import { dayRangeUtc } from '../src/lib/domain/time';
import { book, clean, ensureSeed, guest, seats, setOffset, ONE } from './helpers';

const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const base = (o: Partial<SearchInput> = {}): SearchInput => ({
  from: 'CGK', to: 'SIN', date: day(5), passengers: ONE, cabin: 'economy', currency: 'USD', leg: 'outbound', ...o,
});
const reason = async (p: Promise<unknown>) => p.then(() => 'ok', (e: { code: string; details?: { reason?: string } }) => e.details?.reason ?? e.code);

let directPair: [string, string];
let transitPair: [string, string];

beforeAll(async () => {
  await ensureSeed();
  const d = await pool().query(`SELECT o.iata AS o, d.iata AS d FROM flights f JOIN airports o ON o.id = f.origin_id JOIN airports d ON d.id = f.destination_id
    WHERE f.depart_at > now() + interval '5 days' ORDER BY f.depart_at, f.id LIMIT 1`);
  directPair = [d.rows[0].o, d.rows[0].d];
  const t = await pool().query(`SELECT a.iata AS o, b.iata AS d FROM airports a, airports b WHERE a.is_hub AND b.is_hub AND a.id < b.id
    AND NOT EXISTS (SELECT 1 FROM flights f WHERE f.origin_id = a.id AND f.destination_id = b.id) ORDER BY a.iata, b.iata LIMIT 1`);
  transitPair = [t.rows[0].o, t.rows[0].d];
});
beforeEach(clean);
afterAll(clean);

describe('validasi (AC-2)', () => {
  it('menolak input salah dengan alasan', async () => {
    const [o, d] = directPair;
    const r = (x: Partial<SearchInput>) => reason(searchFlights(base({ from: o, to: d, ...x })));
    expect(await r({ to: o })).toBe('same_airport');
    expect(await r({ date: day(-1) })).toBe('date_in_past');
    expect(await r({ date: '2026-02-30' })).toBe('invalid_date');
    expect(await r({ passengers: { adult: 0, child: 1, infant: 0 } })).toBe('no_adult');
    expect(await r({ passengers: { adult: 1, child: 0, infant: 2 } })).toBe('infant_exceeds_adult');
    expect(await r({ passengers: { adult: 5, child: 4, infant: 1 } })).toBe('too_many_passengers');
    expect(await r({ currency: 'XXX' })).toBe('invalid_currency');
    expect(await r({ from: 'ZZZ' })).toBe('NOT_FOUND');
    expect(await r({ passengers: { adult: 9, child: 0, infant: 0 } })).toBe('ok');
  });
  it('hari ini menurut tanggal lokal bandara asal', async () => {
    const [o, d] = directPair;
    const tz = (await pool().query('SELECT tz FROM airports WHERE iata = $1', [o])).rows[0].tz;
    const localToday = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
    expect(await reason(searchFlights(base({ from: o, to: d, date: localToday })))).toBe('ok');
  });
});

describe('itinerary transit (AC-16): SQL sama dengan aturan domain', () => {
  it('rute hub tanpa penerbangan langsung menghasilkan itinerary 1-2 transit yang sah', async () => {
    const [o, d] = transitPair;
    const res = await searchFlights(base({ from: o, to: d, date: day(6) }));
    expect(res.items.length).toBeGreaterThan(0);
    expect(res.items.every((i) => i.stops >= 1 && i.stops <= 2)).toBe(true);
    const nowT = await now();
    for (const it of res.items) {
      const fl = await loadFlights(pool(), it.flight_ids);
      expect(() => validateItineraries([{ trip: 'outbound', flight_ids: it.flight_ids }], fl, nowT)).not.toThrow();
      expect(it.layovers.every((l) => l.duration_min >= 60 && l.duration_min <= 480)).toBe(true);
      expect(it.total_duration_min).toBeLessThanOrEqual(36 * 60);
      expect(it.segments[0].origin.iata).toBe(o);
      expect(it.segments.at(-1)!.destination.iata).toBe(d);
    }
  });

  it('lengkap: himpunan hasil sama dengan enumerasi brute force (1 transit) dari aturan domain', async () => {
    const [o, d] = transitPair;
    const date = day(6);
    const res = await searchFlights(base({ from: o, to: d, date, filters: { max_stops: 1 } }));
    const org = (await pool().query('SELECT id, tz FROM airports WHERE iata = $1', [o])).rows[0];
    const [start, end] = dayRangeUtc(date, org.tz);
    const all = (await pool().query(
      `SELECT id FROM flights WHERE cabin = 'economy' AND depart_at >= $1 AND depart_at < $2::timestamptz + interval '40 hours'`, [start, end])).rows.map((r) => r.id as string);
    const fm = await loadFlights(pool(), all);
    const nowT = await now();
    const oracle = new Set<string>();
    for (const a of fm.values()) {
      if (a.origin.iata !== o || a.depart_at < start || a.depart_at >= end) continue;
      for (const b of fm.values()) {
        if (b.destination.iata !== d || b.origin_id !== a.destination_id) continue;
        try { validateItineraries([{ trip: 'outbound', flight_ids: [a.id, b.id] }], fm, nowT); oracle.add(`${a.id}:${b.id}`); } catch { /* tidak sah */ }
      }
    }
    expect(new Set(res.items.map((i) => i.flight_ids.join(':')))).toEqual(oracle);
    expect(oracle.size).toBeGreaterThan(0);
  });
});

describe('hasil, filter, sortir', () => {
  it('bentuk item: segmen, transit, bagasi terkecil, kursi terkecil (hanya <= 5), harga mulai dari', async () => {
    const [o, d] = transitPair;
    const res = await searchFlights(base({ from: o, to: d, date: day(6), filters: { max_stops: 1 } }));
    const it = res.items[0];
    const fl = await loadFlights(pool(), it.flight_ids);
    expect(it.baggage_kg).toBe(Math.min(...it.flight_ids.map((id) => fl.get(id)!.baggage_kg)));
    expect(it.segments).toHaveLength(2);
    expect(it.layovers[0].airport.iata).toBe(it.segments[1].origin.iata);
    expect(it.seats_left).toBeNull(); // 150 kursi
    await pool().query('UPDATE flights SET seats_left = 3 WHERE id = $1', [it.flight_ids[1]]);
    const again = await searchFlights(base({ from: o, to: d, date: day(6), filters: { max_stops: 1 } }));
    const same = again.items.find((x) => x.flight_ids.join() === it.flight_ids.join())!;
    expect([same.seats_left, same.segments[0].seats_left, same.segments[1].seats_left]).toEqual([3, null, 3]);
  });

  it('harga mulai dari = tarif + pajak + layanan (tanpa biaya platform) dan sama dengan quote', async () => {
    const [o, d] = directPair;
    const pax = { adult: 2, child: 1, infant: 1 };
    const res = await searchFlights(base({ from: o, to: d, passengers: pax, currency: 'USD' }));
    const it = res.items[0];
    const q = await quote({ itineraries: [{ trip: 'outbound', flight_ids: it.flight_ids }], passengers: pax, currency: 'USD' });
    expect(it.price_from.amount).toBe(q.total.amount - q.price.platform_fee.amount);
  });

  it('AC-15: harga statis sama setelah jam maju sehari; jumlah baris = total', async () => {
    const [o, d] = directPair;
    const run = () => searchFlights(base({ from: o, to: d, date: day(6) }));
    const a = (await run()).items[0];
    await setOffset(24 * 60);
    const b = (await run()).items.find((x) => x.flight_ids.join() === a.flight_ids.join());
    expect(b?.price_from.amount).toBe(a.price_from.amount);
    const q = await quote({ itineraries: [{ trip: 'outbound', flight_ids: a.flight_ids }], passengers: ONE, currency: 'USD' });
    const p = q.price;
    expect(p.fare_subtotal.amount + p.tax.amount + p.service_fee.amount + p.platform_fee.amount + p.rounding.amount).toBe(q.total.amount);
  });

  it('sortir: harga sebagai angka, tercepat, berangkat paling awal, tie-break stabil', async () => {
    const [o, d] = transitPair;
    const get = (sort: SearchInput['sort']) => searchFlights(base({ from: o, to: d, date: day(6), sort, currency: 'IDR' }));
    const cheap = await get('cheapest'), fast = await get('fastest'), early = await get('earliest');
    expect(cheap.items.length).toBeGreaterThan(5);
    const p = cheap.items.map((i) => i.price_from.amount);
    expect(p).toEqual([...p].sort((a, b) => a - b));
    const f = fast.items.map((i) => i.total_duration_min);
    expect(f).toEqual([...f].sort((a, b) => a - b));
    const e = early.items.map((i) => Date.parse(i.segments[0].depart_at));
    expect(e).toEqual([...e].sort((a, b) => a - b));
    expect((await get('cheapest')).items.map((i) => i.flight_ids.join())).toEqual(cheap.items.map((i) => i.flight_ids.join()));
  });

  it('filter: transit maks, harga maks, maskapai, bagasi, jam berangkat pertama', async () => {
    const [o, d] = transitPair;
    const s = (filters: SearchInput['filters']) => searchFlights(base({ from: o, to: d, date: day(6), filters }));
    const all = await s({});
    expect(all.items.some((i) => i.stops === 2)).toBe(true);
    expect((await s({ max_stops: 1 })).items.every((i) => i.stops <= 1)).toBe(true);
    const prices = all.items.map((i) => i.price_from.amount).sort((a, b) => a - b);
    const mid = prices[Math.floor(prices.length / 2)];
    const capped = await s({ max_price: mid });
    expect(capped.items.length).toBeGreaterThan(0);
    expect(capped.items.every((i) => i.price_from.amount <= mid)).toBe(true);
    expect(capped.items.length).toBeLessThan(all.items.length);
    const ai = all.items[0].segments[1].airline.iata;
    const byAirline = await s({ airlines: [ai] });
    expect(byAirline.items.every((i) => i.segments.some((x) => x.airline.iata === ai))).toBe(true);
    expect((await s({ baggage: true })).items.every((i) => i.baggage_kg > 0)).toBe(true);
    const tz = all.items[0].segments[0].origin.tz;
    const hh = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
    const morning = await s({ depart_between: ['00:00', '11:59'] });
    expect(morning.items.every((i) => hh(i.segments[0].depart_at) < '12:00')).toBe(true);
  });

  it('kursi kurang dari penumpang non-bayi: itinerary tidak tampil (FR-S9); bayi tidak dihitung', async () => {
    const [o, d] = directPair;
    const res = await searchFlights(base({ from: o, to: d }));
    const id = res.items[0].flight_ids[0];
    await pool().query('UPDATE flights SET seats_left = 2 WHERE id = $1', [id]);
    const has = async (pax: SearchInput['passengers']) => (await searchFlights(base({ from: o, to: d, passengers: pax }))).items.some((i) => i.flight_ids.includes(id));
    expect([await has({ adult: 2, child: 0, infant: 0 }), await has({ adult: 2, child: 1, infant: 0 }), await has({ adult: 2, child: 0, infant: 2 })]).toEqual([true, false, true]);
  });

  it('batas 100: itinerary langsung tidak tergeser (FR-S13)', () => {
    const list = [
      ...Array.from({ length: 120 }, (_, i) => ({ id: `t${i}`, direct: false })),
      { id: 'd1', direct: true }, { id: 'd2', direct: true },
    ];
    const out = capKeepingDirects(list, (x) => x.direct);
    expect(out).toHaveLength(100);
    expect(out.filter((x) => x.direct)).toHaveLength(2);
    expect(out.filter((x) => !x.direct).map((x) => x.id)).toEqual(list.slice(0, 98).map((x) => x.id)); // urutan sortir terjaga
    expect(capKeepingDirects(list.slice(0, 50), (x) => x.direct)).toHaveLength(50);
  });

  it('jumlah hasil tidak melebihi 100', async () => {
    const r = await pool().query(`SELECT a.iata AS o, b.iata AS d FROM airports a, airports b WHERE a.is_hub AND b.is_hub AND a.id < b.id ORDER BY a.iata, b.iata`);
    for (const { o, d } of r.rows.slice(0, 40)) {
      expect((await searchFlights(base({ from: o, to: d, date: day(6) }))).items.length).toBeLessThanOrEqual(100);
    }
  });
});

describe('jendela jadwal dan sapu hold', () => {
  it('schedule_from/until dari qa_settings (jendela 30 tanggal); di luar jendela hasil kosong', async () => {
    const [o, d] = directPair;
    const res = await searchFlights(base({ from: o, to: d, date: day(45) }));
    const today = new Date().toISOString().slice(0, 10);
    expect(res.items).toEqual([]);
    expect(res.schedule_from).toBe(today);
    expect(res.schedule_until).toBe(new Date(Date.parse(today) + 29 * 86_400_000).toISOString().slice(0, 10));
  });

  it('pencarian menyapu hold kedaluwarsa sehingga sisa kursi akurat', async () => {
    const [o, d] = directPair;
    const res = await searchFlights(base({ from: o, to: d }));
    const id = res.items[0].flight_ids[0];
    const s0 = await seats(id);
    await book([id], guest());
    expect(await seats(id)).toBe(s0 - 1);
    await setOffset(16);
    await searchFlights(base({ from: o, to: d }));
    expect(await seats(id)).toBe(s0);
  });
});

describe('round-trip (FR-S5)', () => {
  it('itinerary pulang berangkat >= 2 jam setelah tiba segmen terakhir pergi', async () => {
    const [o, d] = directPair;
    const out = (await searchFlights(base({ from: o, to: d, date: day(5) }))).items[0];
    const arrive = Date.parse(out.segments.at(-1)!.arrive_at);
    const back = await searchFlights(base({ from: d, to: o, date: day(7), leg: 'return', outbound_itinerary: out.flight_ids }));
    expect(back.items.length).toBeGreaterThan(0);
    expect(back.items.every((i) => Date.parse(i.segments[0].depart_at) >= arrive + 120 * 60_000)).toBe(true);
    // hari yang sama: hanya yang berangkat >= tiba + 2 jam
    const same = await searchFlights(base({ from: d, to: o, date: day(5), leg: 'return', outbound_itinerary: out.flight_ids }));
    expect(same.items.every((i) => Date.parse(i.segments[0].depart_at) >= arrive + 120 * 60_000)).toBe(true);
  });
  it('validasi: tanpa outbound, arah tidak berbalik, tanggal pulang sebelum pergi, id tidak ada', async () => {
    const [o, d] = directPair;
    const out = (await searchFlights(base({ from: o, to: d, date: day(5) }))).items[0];
    const r = (x: Partial<SearchInput>) => reason(searchFlights(base({ from: d, to: o, date: day(7), leg: 'return', outbound_itinerary: out.flight_ids, ...x })));
    expect(await r({ outbound_itinerary: undefined })).toBe('outbound_required');
    expect(await r({ from: o, to: d })).toBe('return_mismatch');
    expect(await r({ date: day(3) })).toBe('return_too_early');
    expect(await r({ outbound_itinerary: ['00000000-0000-4000-8000-000000000000'] })).toBe('NOT_FOUND');
  });
});

describe('autocomplete bandara (FR-S1)', () => {
  it('minimal 2 karakter, maks 10, kode persis lebih dulu', async () => {
    expect(await reason(searchAirports('a'))).toBe('query_too_short');
    expect(await reason(searchAirports(' c '))).toBe('query_too_short');
    const r = await searchAirports('cgk');
    expect(r.items[0].iata).toBe('CGK');
    expect((await searchAirports('ba')).items.length).toBeLessThanOrEqual(10);
    expect((await searchAirports('jak')).items.some((i) => i.city === 'Jakarta')).toBe(true);
    expect((await searchAirports('%%')).items).toEqual([]); // karakter LIKE di-escape
  });
});

describe('performa (PRD 9: p95 < 1 dtk)', () => {
  it('pasangan hub terjauh yang memaksa dua transit', async () => {
    const r = await pool().query(`SELECT a.iata AS o, b.iata AS d FROM airports a, airports b WHERE a.is_hub AND b.is_hub AND a.id < b.id
      AND NOT EXISTS (SELECT 1 FROM flights f WHERE f.origin_id = a.id AND f.destination_id = b.id) ORDER BY a.iata, b.iata`);
    const times: number[] = [];
    for (const { o, d } of r.rows.slice(0, 30)) {
      const t = performance.now();
      await searchFlights(base({ from: o, to: d, date: day(8) }));
      times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    expect(times[Math.floor(times.length * 0.95)]).toBeLessThan(1000);
  });
});

