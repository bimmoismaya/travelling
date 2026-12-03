// Satu-satunya fungsi harga (PRD 8). Dipakai quote, pembuatan pesanan, dan opsi pembayaran.
// Semua aritmetika integer (USD sen); konversi memakai BigInt.
import { isBugActive } from '../bugs';

export type Counts = { adult: number; child: number; infant: number };
export type PriceSegment = { base_price: number; depart_at: Date; origin_tz: string };
export type Fx = { rate: string; minor_units: number }; // rate: numeric(18,8) sebagai string
export type Method = 'platform_balance' | 'card' | 'bank_transfer' | 'ewallet';
export const METHODS: Method[] = ['platform_balance', 'card', 'bank_transfer', 'ewallet'];

export type Breakdown = {
  fare_subtotal: number;
  tax: number;
  service_fee: number;
  platform_fee: number;
  total_usd: number; // T0
};

const TYPE_BP = { adult: 10000, child: 7500, infant: 1000 } as const;
const dayBp = (d: number) => (d >= 60 ? 9000 : d >= 30 ? 10000 : d >= 14 ? 11000 : d >= 7 ? 12500 : 15000);

const fmts = new Map<string, Intl.DateTimeFormat>();
/** Tanggal lokal YYYY-MM-DD dari waktu UTC di zona tz. */
export function localDate(d: Date, tz: string): string {
  let f = fmts.get(tz);
  if (!f) fmts.set(tz, (f = new Intl.DateTimeFormat('en-CA', { timeZone: tz })));
  return f.format(d);
}
const dayMs = (iso: string) => Date.parse(iso + 'T00:00:00Z');

function rateInt(rate: string): bigint {
  const [i, f = ''] = rate.split('.');
  return BigInt(i) * 100_000_000n + BigInt(f.padEnd(8, '0').slice(0, 8));
}

/** USD sen -> satuan terkecil mata uang, dibulatkan setengah ke atas, sekali. */
export function convert(usdCents: number, fx: Fx): number {
  const num = BigInt(usdCents) * rateInt(fx.rate) * 10n ** BigInt(fx.minor_units);
  const den = 100n * 100_000_000n;
  // INTENTIONAL-BUG: jpy_rounding
  if (fx.minor_units === 0 && isBugActive('jpy_rounding')) return Number(num / den);
  return Number((2n * num + den) / (2n * den));
}

export function methodSurchargeUsd(method: Method, t0: number): number {
  switch (method) {
    case 'platform_balance':
      return 0;
    case 'card':
      return Math.floor((t0 * 29 + 500) / 1000);
    case 'ewallet':
      // INTENTIONAL-BUG: surcharge_wrong_method
      return Math.floor((t0 * (isBugActive('surcharge_wrong_method') ? 29 : 15) + 500) / 1000);
    case 'bank_transfer':
      return 100;
  }
}

/** Total bayar per metode, dalam mata uang pesanan. surcharge = total bayar - total_amount. */
export function paymentTotals(t0: number, fx: Fx, method: Method) {
  const total_to_pay = convert(t0 + methodSurchargeUsd(method, t0), fx);
  return { total_to_pay, surcharge: total_to_pay - convert(t0, fx) };
}

/** Baris tampilan: tiap baris dikonversi sendiri; selisih ke total menjadi "rounding". */
export function priceRows(b: Breakdown, fx: Fx) {
  const fare_subtotal = convert(b.fare_subtotal, fx);
  const tax = convert(b.tax, fx);
  const service_fee = convert(b.service_fee, fx);
  const platform_fee = convert(b.platform_fee, fx);
  const total = convert(b.total_usd, fx);
  return { fare_subtotal, tax, service_fee, platform_fee, rounding: total - (fare_subtotal + tax + service_fee + platform_fee), total };
}

/** Tanggal acuan harga: seed_base_date (statis) atau tanggal jam aplikasi bila DYNAMIC_PRICING. */
export function priceRefDate(seedBaseDate: string, dynamic: boolean, now: Date): string {
  return dynamic ? now.toISOString().slice(0, 10) : seedBaseDate;
}

export function computeQuote(input: { segments: PriceSegment[]; counts: Counts; fx: Fx; refDate: string }) {
  const { segments, counts, fx, refDate } = input;
  const segment_fares = segments.map((s) => {
    const days = Math.round((dayMs(localDate(s.depart_at, s.origin_tz)) - dayMs(refDate)) / 86_400_000);
    return (['adult', 'child', 'infant'] as const).reduce((sum, t) => {
      const fare = Math.floor((s.base_price * dayBp(days) * TYPE_BP[t] + 50_000_000) / 100_000_000);
      return sum + fare * counts[t];
    }, 0);
  });
  const fare_subtotal = segment_fares.reduce((a, b) => a + b, 0);
  const tax = Math.floor((fare_subtotal * 10 + 50) / 100); // sekali untuk seluruh pesanan
  // INTENTIONAL-BUG: transit_fee_once
  const service_fee = 300 * (counts.adult + counts.child) * (isBugActive('transit_fee_once') ? 1 : segments.length); // per segmen, bayi bebas
  const base = fare_subtotal + tax + service_fee;
  const pct = Math.floor((base * 25 + 500) / 1000);
  // INTENTIONAL-BUG: platform_fee_min_ignored
  const platform_fee = isBugActive('platform_fee_min_ignored') ? pct : Math.max(pct, 200); // sekali per pesanan
  const breakdown: Breakdown = { fare_subtotal, tax, service_fee, platform_fee, total_usd: base + platform_fee };
  return { breakdown, segment_fares, fx_rate: fx.rate, total_amount: convert(breakdown.total_usd, fx), rows: priceRows(breakdown, fx) };
}
