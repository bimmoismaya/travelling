import { createHash } from 'node:crypto';
import airportData from './airports.json';
import airlineData from './airlines.json';
import routeData from './routes.json';

export const FX: [string, number, number][] = [
  ['USD', 1, 2],
  ['IDR', 16000, 0],
  ['EUR', 0.92, 2],
  ['JPY', 150, 0],
  ['SGD', 1.35, 2],
  ['MYR', 4.7, 2],
  ['AUD', 1.5, 2],
  ['GBP', 0.79, 2],
];

export const WINDOW_DAYS = 30;

function mulberry32(seed: number) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** UUID deterministik dari (seed, jenis, kunci): data referensi identik antar seed. */
export function uuidOf(seed: number, kind: string, key: string): string {
  const h = createHash('md5').update(`${seed}:${kind}:${key}`).digest('hex').split('');
  h[12] = '4';
  h[16] = '89ab'[parseInt(h[16], 16) % 4];
  const s = h.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20, 32)}`;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function tzOffsetMs(ts: number, tz: string): number {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    fmtCache.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(ts)).map((x) => [x.type, +x.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ts / 1000) * 1000 - (ts % 1000);
}

/** Jam dinding lokal (tanggal + menit sejak tengah malam) di zona tz menjadi epoch UTC (ms). */
export function localToUtc(dateMs: number, minutes: number, tz: string): number {
  const guess = dateMs + minutes * 60_000;
  let utc = guess - tzOffsetMs(guess, tz);
  utc = guess - tzOffsetMs(utc, tz);
  return utc;
}

export function distanceKm(a: [number, number], b: [number, number]): number {
  const r = (x: number) => (x * Math.PI) / 180;
  const h = Math.sin(r(b[0] - a[0]) / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(r(b[1] - a[1]) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export type FlightRow = {
  id: string; airline_id: string; flight_no: string; origin_id: string; destination_id: string;
  depart_at: string; arrive_at: string; cabin: 'economy' | 'premium' | 'business';
  base_price: number; baggage_kg: number; seats_total: number;
};

export function generate(seed: number, baseDate: string) {
  const hubs = new Set<string>(airportData.hubs);
  const airports = airportData.airports.map(([iata, name, city, country, tz, lat, lon]) => ({
    id: uuidOf(seed, 'airport', iata as string),
    iata: iata as string, name: name as string, city: city as string, country: country as string,
    tz: tz as string, lat: lat as number, lon: lon as number, is_hub: hubs.has(iata as string),
  }));
  const apByIata = new Map(airports.map((a) => [a.iata, a]));
  const airlines = (airlineData as string[][]).map(([iata, name]) => ({ id: uuidOf(seed, 'airline', iata), iata, name }));

  const rnd = mulberry32(seed);
  const base = Date.parse(baseDate + 'T00:00:00Z');
  const flights: FlightRow[] = [];
  const seen = new Set<string>();
  const directed = (routeData as string[][]).flatMap(([a, b]) => [[a, b], [b, a]]);

  for (const [from, to] of directed) {
    const o = apByIata.get(from)!, d = apByIata.get(to)!;
    const dist = Math.round(distanceKm([o.lat, o.lon], [d.lat, d.lon]));
    const durMin = Math.round((dist / 800) * 60) + 30;
    const eco = 4000 + 8 * dist;
    for (let day = 0; day < WINDOW_DAYS; day++) {
      const n = 1 + Math.floor(rnd() * 3);
      for (let i = 0; i < n; i++) {
        const win = 1440 / n;
        const minute = Math.floor((i * win + rnd() * win) / 5) * 5;
        const departMs = localToUtc(base + day * 86_400_000, minute, o.tz);
        const ai = Math.floor(rnd() * airlines.length);
        let no: string;
        do no = `${airlines[ai].iata}${100 + Math.floor(rnd() * 900)}`;
        while (seen.has(`${no}|${departMs}`));
        seen.add(`${no}|${departMs}`);
        const dep = new Date(departMs).toISOString();
        const arr = new Date(departMs + durMin * 60_000).toISOString();
        const noBag = ai % 5 === 0; // sebagian maskapai: economy tanpa bagasi
        for (const [cabin, price, bag, seats] of [
          ['economy', eco, noBag ? 0 : 20, 150],
          ['premium', Math.round(eco * 1.6), 30, 30],
          ['business', Math.round(eco * 2.8), 40, 20],
        ] as const) {
          flights.push({
            id: uuidOf(seed, 'flight', `${no}|${dep}|${cabin}`), airline_id: airlines[ai].id, flight_no: no,
            origin_id: o.id, destination_id: d.id, depart_at: dep, arrive_at: arr, cabin,
            base_price: price, baggage_kg: bag, seats_total: seats,
          });
        }
      }
    }
  }
  return { airports, airlines, flights };
}
