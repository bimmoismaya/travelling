import { describe, expect, it } from 'vitest';
import { computeQuote, convert, methodSurchargeUsd, paymentTotals, priceRows } from '../src/lib/domain/pricing';

const USD = { rate: '1.00000000', minor_units: 2 };
const IDR = { rate: '16000.00000000', minor_units: 0 };
const JPY = { rate: '150.00000000', minor_units: 0 };
// acuan 2026-11-26, berangkat 2026-12-10 => selisih 14 hari => faktor 1,10
const at = (iso: string) => new Date(iso);
const seg = (base: number) => ({ base_price: base, depart_at: at('2026-12-10T01:30:00Z'), origin_tz: 'Asia/Jakarta' });
const REF = '2026-11-26';

describe('computeQuote', () => {
  it('contoh API.md: dua dewasa, dua segmen, USD', () => {
    const q = computeQuote({ segments: [seg(11040), seg(90720)], counts: { adult: 2, child: 0, infant: 0 }, fx: USD, refDate: REF });
    expect(q.breakdown).toEqual({ fare_subtotal: 223872, tax: 22387, service_fee: 1200, platform_fee: 6186, total_usd: 253645 });
    expect(q.total_amount).toBe(253645);
    expect(q.segment_fares).toEqual([2 * 12144, 2 * 99792]);
  });
  it('pajak sekali, biaya layanan per segmen (AC-17), bayi bebas layanan', () => {
    const one = computeQuote({ segments: [seg(10000)], counts: { adult: 1, child: 1, infant: 1 }, fx: USD, refDate: REF });
    const two = computeQuote({ segments: [seg(10000), seg(10000)], counts: { adult: 1, child: 1, infant: 1 }, fx: USD, refDate: REF });
    expect(one.breakdown.service_fee).toBe(600); // 2 penumpang non-bayi x 1 segmen
    expect(two.breakdown.service_fee).toBe(1200);
    expect(two.breakdown.tax).toBe(Math.floor((two.breakdown.fare_subtotal * 10 + 50) / 100));
  });
  it('faktor tipe: anak 0,75 dan bayi 0,10, dibulatkan per penumpang', () => {
    const q = computeQuote({ segments: [{ ...seg(10001), depart_at: at('2026-12-01T01:30:00Z') }], counts: { adult: 0, child: 1, infant: 1 }, fx: USD, refDate: REF });
    // 5 hari => faktor 1,50: anak round(10001*1.5*.75)=11251 (11251.125), bayi round(10001*1.5*.1)=1500 (1500.15)
    expect(q.segment_fares[0]).toBe(11251 + 1500);
  });
  it('batas faktor hari: 6/7, 13/14, 29/30, 59/60 hari', () => {
    const f = (days: number) => {
      const d = new Date(Date.UTC(2026, 10, 26 + days, 5));
      return computeQuote({ segments: [{ base_price: 100000, depart_at: d, origin_tz: 'UTC' }], counts: { adult: 1, child: 0, infant: 0 }, fx: USD, refDate: REF }).segment_fares[0];
    };
    expect([f(6), f(7), f(13), f(14), f(29), f(30), f(59), f(60)]).toEqual([150000, 125000, 125000, 110000, 110000, 100000, 100000, 90000]);
  });
  it('tanggal keberangkatan memakai zona bandara asal', () => {
    // 2026-12-09T20:00Z = 10 Des 03:00 di Jakarta (14 hari => 1,10), tapi 9 Des di UTC (13 hari => 1,25)
    const d = at('2026-12-09T20:00:00Z');
    const q = (tz: string) => computeQuote({ segments: [{ base_price: 100000, depart_at: d, origin_tz: tz }], counts: { adult: 1, child: 0, infant: 0 }, fx: USD, refDate: REF }).segment_fares[0];
    expect([q('Asia/Jakarta'), q('UTC')]).toEqual([110000, 125000]);
  });
  it('biaya platform: minimum 200 sen dan 2,5% (AC-18)', () => {
    const small = computeQuote({ segments: [{ ...seg(100), depart_at: at('2027-03-01T00:00:00Z') }], counts: { adult: 1, child: 0, infant: 0 }, fx: USD, refDate: REF });
    expect(small.breakdown.platform_fee).toBe(200);
    const big = computeQuote({ segments: [seg(100000)], counts: { adult: 1, child: 0, infant: 0 }, fx: USD, refDate: REF });
    const base = big.breakdown.fare_subtotal + big.breakdown.tax + big.breakdown.service_fee;
    expect(big.breakdown.platform_fee).toBe(Math.floor((base * 25 + 500) / 1000));
  });
});

describe('konversi dan pembulatan', () => {
  it('IDR dan JPY tanpa desimal, setengah ke atas', () => {
    expect(convert(253645, IDR)).toBe(40_583_200);
    expect(convert(1, JPY)).toBe(2); // 1,5 -> 2
    expect(convert(3, JPY)).toBe(5); // 4,5 -> 5
    expect(convert(10, { rate: '0.92000000', minor_units: 2 })).toBe(9); // 9,2 sen
  });
  it('baris Pembulatan membuat jumlah baris sama dengan total', () => {
    const q = computeQuote({ segments: [seg(11040), seg(90720)], counts: { adult: 2, child: 0, infant: 0 }, fx: JPY, refDate: REF });
    const r = q.rows;
    expect(r.fare_subtotal + r.tax + r.service_fee + r.platform_fee + r.rounding).toBe(r.total);
    expect(r.total).toBe(q.total_amount);
    const odd = priceRows({ fare_subtotal: 1, tax: 1, service_fee: 1, platform_fee: 1, total_usd: 4 }, JPY);
    expect(odd.rounding).toBe(odd.total - (2 + 2 + 2 + 2));
    expect(odd.rounding).not.toBe(0);
  });
});

describe('biaya metode (AC-19)', () => {
  it('contoh API.md dari T0 = 253645', () => {
    expect(['platform_balance', 'card', 'bank_transfer', 'ewallet'].map((m) => methodSurchargeUsd(m as never, 253645))).toEqual([0, 7356, 100, 3805]);
  });
  it('total bayar dikonversi sekali; surcharge = total bayar - total pesanan', () => {
    const p = paymentTotals(253645, IDR, 'card');
    expect(p.total_to_pay).toBe(convert(253645 + 7356, IDR));
    expect(p.surcharge + convert(253645, IDR)).toBe(p.total_to_pay);
    expect(paymentTotals(253645, IDR, 'platform_balance').surcharge).toBe(0);
  });
});
