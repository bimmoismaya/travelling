// FR-X1 sampai FR-X8 (kecuali X5 yang menunggu Fase 4): permintaan paralel nyata ke database.
import { afterAll, beforeAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { metrics, pool } from '../src/lib/db';
import { cancelBooking, createBooking, pay, quote, sweepHolds } from '../src/lib/domain/bookings';
import { now } from '../src/lib/clock';
import { ONE, book, chains, clean, count, directs, ensureSeed, fillPassengers, guest, limitSeats, seatViolations, seats, seedUser, setOffset, withAccess } from './helpers';

const ROUNDS = 8;
const raw = (ids: string[], ctx: Parameters<typeof createBooking>[1], total: { amount: number; currency: string }) =>
  createBooking({ itineraries: [{ trip: 'outbound', flight_ids: ids }], passengers: ONE, currency: 'USD', quoted_total: total }, ctx);
const quoteOf = (ids: string[]) => quote({ itineraries: [{ trip: 'outbound', flight_ids: ids }], passengers: ONE, currency: 'USD' }).then((q) => q.total);
const status = async () => (await pool().query('SELECT status FROM bookings')).rows.map((r) => r.status);

beforeAll(ensureSeed);
beforeEach(clean);
afterEach(async () => expect(await seatViolations()).toEqual([])); // invarian kursi (DATABASE 5.9)
afterAll(clean);

describe('FR-X1 / AC-21: kursi terakhir diperebutkan', () => {
  it('tepat satu berhasil, satu SOLD_OUT, seats_left tidak negatif', async () => {
    const [d] = await directs(1);
    const total = await quoteOf([d]);
    for (let i = 0; i < ROUNDS; i++) {
      await clean();
      await limitSeats(d, 1);
      const r = await Promise.allSettled([raw([d], guest(), total), raw([d], guest(), total)]);
      const codes = r.map((x) => (x.status === 'fulfilled' ? 'ok' : (x.reason as { code: string }).code)).sort();
      expect(codes).toEqual(['SOLD_OUT', 'ok']);
      expect(await seats(d)).toBe(0);
      expect(await count('bookings')).toBe(1);
    }
  });
  it('banyak pembeli serentak: yang berhasil persis sebanyak kursi', async () => {
    const [d] = await directs(1);
    const total = await quoteOf([d]);
    await limitSeats(d, 3);
    const r = await Promise.allSettled(Array.from({ length: 8 }, () => raw([d], guest(), total)));
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(3);
    expect(await seats(d)).toBe(0);
  });
});

describe('FR-X2 / AC-22: bayar serentak', () => {
  it('satu baris payments, semua respons 200 dengan pembayaran yang sama', async () => {
    const [d] = await directs(1);
    for (let i = 0; i < 5; i++) {
      await clean();
      const ctx = guest();
      const bk = await book([d], ctx);
      const c = withAccess(ctx, bk.id);
      await fillPassengers(bk.id, c);
      const methods = ['card', 'ewallet', 'platform_balance', 'bank_transfer', 'card'] as const;
      const r = await Promise.all(methods.map((m) => pay(bk.id, m, c)));
      expect(await count('payments')).toBe(1);
      expect(new Set(r.map((x) => JSON.stringify(x.payment))).size).toBe(1);
      expect(r.every((x) => x.status === 'TICKETED')).toBe(true);
      expect(await count('booking_status_history', "to_status = 'TICKETED'")).toBe(1);
      expect(await count('passengers', 'ticket_number IS NOT NULL')).toBe(1);
    }
  });
});

describe('FR-X3 / AC-23: bayar vs batal', () => {
  it('satu menang, lawan INVALID_STATE, kursi konsisten dengan status akhir', async () => {
    const [d] = await directs(1);
    const d0 = await seats(d);
    const wins = { pay: 0, cancel: 0 };
    for (let i = 0; i < ROUNDS * 2; i++) {
      await clean();
      const ctx = guest();
      const bk = await book([d], ctx);
      const c = withAccess(ctx, bk.id);
      await fillPassengers(bk.id, c);
      const [p, k] = await Promise.allSettled([pay(bk.id, 'card', c), cancelBooking(bk.id, c)]);
      expect([p.status, k.status].filter((s) => s === 'fulfilled')).toHaveLength(1);
      const loser = (p.status === 'rejected' ? p : k) as PromiseRejectedResult;
      expect(loser.reason.code).toBe('INVALID_STATE');
      if (p.status === 'fulfilled') {
        wins.pay++;
        expect(await status()).toEqual(['TICKETED']);
        expect([await count('payments'), await seats(d)]).toEqual([1, d0 - 1]);
      } else {
        wins.cancel++;
        expect(await status()).toEqual(['CANCELLED']);
        expect([await count('payments'), await seats(d)]).toEqual([0, d0]);
      }
    }
    expect(wins.pay + wins.cancel).toBe(ROUNDS * 2);
  });
});

describe('FR-X4: bayar vs sapu hold', () => {
  it('hold habis: bayar HOLD_EXPIRED, status EXPIRED sekali, kursi kembali sekali, tanpa payments', async () => {
    const [d] = await directs(1);
    const d0 = await seats(d);
    for (let i = 0; i < ROUNDS; i++) {
      await clean();
      const ctx = guest();
      const bk = await book([d], ctx);
      const c = withAccess(ctx, bk.id);
      await fillPassengers(bk.id, c);
      await setOffset(16);
      const [p] = await Promise.allSettled([pay(bk.id, 'card', c), sweepHolds(await now())]);
      expect((p as PromiseRejectedResult).reason.code).toBe('HOLD_EXPIRED');
      expect(await status()).toEqual(['EXPIRED']);
      expect([await count('payments'), await seats(d), await count('booking_status_history', "to_status = 'EXPIRED'")]).toEqual([0, d0, 1]);
    }
  });
  it('hold aktif: sapuan tidak menyentuh, bayar berhasil', async () => {
    const [d] = await directs(1);
    const ctx = guest();
    const bk = await book([d], ctx);
    const c = withAccess(ctx, bk.id);
    await fillPassengers(bk.id, c);
    await Promise.all([pay(bk.id, 'card', c), sweepHolds(await now())]);
    expect(await status()).toEqual(['TICKETED']);
  });
});

describe('FR-X6 / AC-24: batas PENDING', () => {
  it('empat pembuatan serentak oleh guest yang sama: maksimal 3 PENDING', async () => {
    const [d] = await directs(1);
    const total = await quoteOf([d]);
    for (let i = 0; i < ROUNDS; i++) {
      await clean();
      const ctx = guest();
      const r = await Promise.allSettled(Array.from({ length: 4 }, () => raw([d], ctx, total)));
      expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(3);
      expect((r.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason.code).toBe('TOO_MANY_PENDING');
      expect(await count('bookings', "status = 'PENDING'")).toBe(3);
    }
  });
  it('sama untuk user login', async () => {
    const [d] = await directs(1);
    const total = await quoteOf([d]);
    const u = await seedUser();
    const r = await Promise.allSettled(Array.from({ length: 4 }, () => raw([d], u, total)));
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(3);
  });
});

describe('FR-X7: sapu hold vs batal', () => {
  it('kursi dikembalikan tepat sekali', async () => {
    const [d] = await directs(1);
    const d0 = await seats(d);
    for (let i = 0; i < ROUNDS * 2; i++) {
      await clean();
      const ctx = guest();
      const bk = await book([d], ctx, { adult: 2, child: 0, infant: 0 });
      await setOffset(16);
      await Promise.allSettled([cancelBooking(bk.id, withAccess(ctx, bk.id)), sweepHolds(await now())]);
      expect(await seats(d)).toBe(d0);
      expect(await status()).toEqual(['EXPIRED']);
    }
  });
  it('batal sah (hold aktif) bersama sapuan: kursi kembali sekali', async () => {
    const [d] = await directs(1);
    const d0 = await seats(d);
    for (let i = 0; i < ROUNDS; i++) {
      await clean();
      const ctx = guest();
      const bk = await book([d], ctx);
      await Promise.all([cancelBooking(bk.id, withAccess(ctx, bk.id)), sweepHolds(await now())]);
      expect(await seats(d)).toBe(d0);
      expect(await status()).toEqual(['CANCELLED']);
    }
  });
});

describe('FR-X8: multi-segmen tanpa deadlock', () => {
  it('pesanan serentak pada penerbangan yang saling tumpang tindih', async () => {
    const [[a, b]] = await chains(1);
    const totals = { ab: await quoteOf([a, b]), a: await quoteOf([a]), b: await quoteOf([b]) };
    const before = metrics.deadlock_retry;
    for (let i = 0; i < 4; i++) {
      await clean();
      const jobs = Array.from({ length: 12 }, (_, k) =>
        k % 3 === 0 ? raw([a, b], guest(), totals.ab) : k % 3 === 1 ? raw([a], guest(), totals.a) : raw([b], guest(), totals.b),
      );
      const r = await Promise.allSettled(jobs);
      expect(r.every((x) => x.status === 'fulfilled')).toBe(true);
      expect([await seats(a), await seats(b)]).toEqual([150 - 8, 150 - 8]);
    }
    expect(metrics.deadlock_retry - before).toBe(0);
  });
  it('pembatalan serentak banyak pesanan multi-segmen: kursi pulih penuh', async () => {
    const [[a, b]] = await chains(1);
    const bks = [];
    for (let i = 0; i < 3; i++) {
      const ctx = guest();
      const bk = await book([a, b], ctx);
      bks.push(cancelBooking(bk.id, withAccess(ctx, bk.id)));
    }
    await Promise.all(bks);
    expect([await seats(a), await seats(b)]).toEqual([150, 150]);
    expect(metrics.deadlock_retry).toBe(0);
  });
});
