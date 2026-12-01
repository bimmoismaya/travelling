import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/lib/db';
import { cancelBooking, getBooking, isDue, pay, paymentOptions, quote, sweepHolds } from '../src/lib/domain/bookings';
import { now } from '../src/lib/clock';
import { book, chains, clean, code, contact, count, directs, ensureSeed, fillPassengers, guest, seats, seedUser, setOffset, withAccess } from './helpers';

beforeAll(ensureSeed);
beforeEach(clean);
afterAll(clean);

describe('pembuatan pesanan', () => {
  it('menahan kursi non-bayi per segmen, PENDING, hold 15 menit, riwayat, PNR', async () => {
    const [[a, b]] = await chains(1);
    const [a0, b0] = [await seats(a), await seats(b)];
    const ctx = guest();
    const counts = { adult: 2, child: 1, infant: 1 };
    const bk = await book([a, b], ctx, counts);
    expect([await seats(a), await seats(b)]).toEqual([a0 - 3, b0 - 3]); // bayi tidak memakai kursi
    expect(bk.status).toBe('PENDING');
    expect(bk.pnr).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    expect(bk.segments.map((s) => s.position)).toEqual([1, 2]);
    expect(bk.segments[1].layover_min).toBeGreaterThanOrEqual(60);
    expect(Date.parse(bk.hold_expires_at) - Date.now()).toBeGreaterThan(14 * 60_000);
    expect(Date.parse(bk.hold_expires_at) - Date.now()).toBeLessThanOrEqual(15 * 60_000);
    const h = await pool().query('SELECT from_status, to_status, actor_type FROM booking_status_history');
    expect(h.rows).toEqual([{ from_status: null, to_status: 'PENDING', actor_type: 'guest' }]);
    const sg = await pool().query('SELECT seats, fare_usd_cents FROM booking_segments ORDER BY position');
    expect(sg.rows.map((r) => r.seats)).toEqual([3, 3]);
  });

  it('PRICE_CHANGED bila quoted_total beda, dengan total baru; mata uang berbeda ditolak', async () => {
    const [d] = await directs(1);
    const { createBooking } = await import('../src/lib/domain/bookings');
    const q = await quote({ itineraries: [{ trip: 'outbound', flight_ids: [d] }], passengers: { adult: 1, child: 0, infant: 0 }, currency: 'IDR' });
    const input = { itineraries: [{ trip: 'outbound' as const, flight_ids: [d] }], passengers: { adult: 1, child: 0, infant: 0 }, currency: 'IDR' };
    const err = await createBooking({ ...input, quoted_total: { amount: q.total.amount + 1, currency: 'IDR' } }, guest()).catch((e) => e);
    expect(err.code).toBe('PRICE_CHANGED');
    expect(err.details.new_total).toEqual(q.total);
    expect(await code(createBooking({ ...input, quoted_total: { amount: q.total.amount, currency: 'USD' } }, guest()))).toBe('VALIDATION_FAILED');
    expect(await count('bookings')).toBe(0);
  });

  it('semua segmen atau tidak ada: satu segmen habis => SOLD_OUT, tidak ada kursi tertahan', async () => {
    const [[a, b]] = await chains(1);
    await pool().query('UPDATE flights SET seats_left = 0 WHERE id = $1', [b]);
    const a0 = await seats(a);
    expect(await code(book([a, b], guest()))).toBe('SOLD_OUT'); // quote memeriksa kursi
    const { createBooking } = await import('../src/lib/domain/bookings');
    await pool().query('UPDATE flights SET seats_left = 9 WHERE id = $1', [b]);
    const q = await quote({ itineraries: [{ trip: 'outbound', flight_ids: [a, b] }], passengers: { adult: 1, child: 0, infant: 0 }, currency: 'USD' });
    await pool().query('UPDATE flights SET seats_left = 0 WHERE id = $1', [b]); // habis setelah quote
    const input = { itineraries: [{ trip: 'outbound' as const, flight_ids: [a, b] }], passengers: { adult: 1, child: 0, infant: 0 }, currency: 'USD', quoted_total: q.total };
    expect(await code(createBooking(input, guest()))).toBe('SOLD_OUT');
    expect(await seats(a)).toBe(a0);
    expect(await count('bookings')).toBe(0);
  });

  it('maksimal 3 PENDING per guest; pembatalan dan hold habis membebaskan slot (AC-9)', async () => {
    const ids = await directs(5);
    const ctx = guest();
    const made = [];
    for (const id of ids.slice(0, 3)) made.push(await book([id], ctx));
    expect(await code(book([ids[3]], ctx))).toBe('TOO_MANY_PENDING');
    await cancelBooking(made[0].id, withAccess(ctx, made[0].id));
    expect(await code(book([ids[3]], ctx))).toBe('ok');
    // guest lain tidak terpengaruh
    expect(await code(book([ids[4]], guest()))).toBe('ok');
    // hold habis tidak dihitung
    await setOffset(20);
    expect(await code(book([ids[0]], ctx))).toBe('ok');
  });
});

describe('penumpang dan pembayaran', () => {
  it('bayar tanpa kontak/penumpang: PASSENGERS_INCOMPLETE dengan details.missing', async () => {
    const [d] = await directs(1);
    const ctx = guest();
    const bk = await book([d], ctx);
    const c = withAccess(ctx, bk.id);
    const err = await pay(bk.id, 'card', c).catch((e) => e);
    expect([err.code, err.details.missing]).toEqual(['PASSENGERS_INCOMPLETE', ['contact', 'passengers']]);
    expect(await count('payments')).toBe(0);
  });

  it('bayar: satu payments, TICKETED, tiket 13 digit, biaya metode; bayar ulang idempoten (AC-5, AC-6, AC-19)', async () => {
    const [d] = await directs(1);
    const ctx = guest();
    const bk = await book([d], ctx, { adult: 2, child: 0, infant: 0 });
    const c = withAccess(ctx, bk.id);
    await fillPassengers(bk.id, c, { adult: 2, child: 0, infant: 0 });
    const opts = await paymentOptions(bk.id, c);
    const card = opts.options.find((o) => o.method === 'card')!;
    expect(opts.options.map((o) => o.method)).toEqual(['platform_balance', 'card', 'bank_transfer', 'ewallet']);

    const paid = await pay(bk.id, 'card', c);
    expect(paid.status).toBe('TICKETED');
    expect(paid.payment!.amount).toEqual(card.total_to_pay);
    expect(paid.payment!.surcharge_amount).toEqual(card.surcharge);
    expect(paid.payment!.amount.amount).toBe(bk.price.total.amount + card.surcharge.amount);
    expect(paid.price.total).toEqual(bk.price.total); // total pesanan tidak berubah
    expect(paid.passengers.map((p) => p.ticket_number)).toSatisfy((t: string[]) => t.every((x) => /^999\d{10}$/.test(x)) && new Set(t).size === 2);

    const again = await pay(bk.id, 'platform_balance', c);
    expect(again.payment).toEqual(paid.payment);
    expect(await count('payments')).toBe(1);
    const h = await pool().query("SELECT to_status, actor_type FROM booking_status_history WHERE to_status = 'TICKETED'");
    expect(h.rows).toEqual([{ to_status: 'TICKETED', actor_type: 'guest' }]);
  });

  it('metode tidak dikenal: VALIDATION_FAILED', async () => {
    const [d] = await directs(1);
    const ctx = guest();
    const bk = await book([d], ctx);
    expect(await code(pay(bk.id, 'bitcoin' as never, withAccess(ctx, bk.id)))).toBe('VALIDATION_FAILED');
  });

  it('paspor dimasking di respons dan tidak bocor', async () => {
    const [d] = await directs(1);
    const ctx = guest();
    const bk = await book([d], ctx);
    const v = await fillPassengers(bk.id, withAccess(ctx, bk.id));
    expect(v.passengers[0].passport_masked).toMatch(/^\*{4}\d{4}$/);
    expect(JSON.stringify(v)).not.toContain('X12345');
    expect(v.contact).toEqual(contact);
  });

  it('IDR: total_amount, baris, dan total bayar konsisten', async () => {
    const [d] = await directs(1);
    const ctx = guest();
    const bk = await book([d], ctx, { adult: 1, child: 1, infant: 0 }, 'IDR');
    const p = bk.price;
    expect(p.fare_subtotal.amount + p.tax.amount + p.service_fee.amount + p.platform_fee.amount + p.rounding.amount).toBe(p.total.amount);
    expect(Number.isInteger(p.total.amount)).toBe(true);
  });
});

describe('batal, hold habis, status', () => {
  it('batal PENDING mengembalikan kursi semua segmen sekali; batal ulang INVALID_STATE', async () => {
    const [[a, b]] = await chains(1);
    const [a0, b0] = [await seats(a), await seats(b)];
    const ctx = guest();
    const bk = await book([a, b], ctx, { adult: 2, child: 0, infant: 0 });
    const c = withAccess(ctx, bk.id);
    expect((await cancelBooking(bk.id, c)).status).toBe('CANCELLED');
    expect([await seats(a), await seats(b)]).toEqual([a0, b0]);
    expect(await code(cancelBooking(bk.id, c))).toBe('INVALID_STATE');
    expect(await code(pay(bk.id, 'card', c))).toBe('INVALID_STATE');
    expect([await seats(a), await seats(b)]).toEqual([a0, b0]);
  });

  it('hold habis: GET 200 EXPIRED + kursi kembali; aksi lain HOLD_EXPIRED (AC-8)', async () => {
    const [d] = await directs(1);
    const d0 = await seats(d);
    const ctx = guest();
    const bk = await book([d], ctx);
    const c = withAccess(ctx, bk.id);
    await fillPassengers(bk.id, c);
    await setOffset(16);
    expect((await getBooking(bk.id, c)).status).toBe('EXPIRED');
    expect(await seats(d)).toBe(d0);
    for (const act of [() => pay(bk.id, 'card', c), () => cancelBooking(bk.id, c), () => paymentOptions(bk.id, c), () => fillPassengers(bk.id, c)])
      expect(await code(act())).toBe('HOLD_EXPIRED');
    expect(await seats(d)).toBe(d0); // tidak dikembalikan dua kali
    expect((await getBooking(bk.id, c)).status).toBe('EXPIRED'); // GET tetap 200
    expect(await count('payments')).toBe(0);
  });

  it('bayar pada pesanan hold habis (belum disapu) mengedaluwarsakan dan HOLD_EXPIRED', async () => {
    const [d] = await directs(1);
    const d0 = await seats(d);
    const ctx = guest();
    const bk = await book([d], ctx);
    const c = withAccess(ctx, bk.id);
    await fillPassengers(bk.id, c);
    await setOffset(16);
    expect(await code(pay(bk.id, 'card', c))).toBe('HOLD_EXPIRED');
    const s = await pool().query('SELECT status FROM bookings');
    expect(s.rows[0].status).toBe('EXPIRED');
    expect(await seats(d)).toBe(d0);
    const h = await pool().query("SELECT actor_type, reason FROM booking_status_history WHERE to_status = 'EXPIRED'");
    expect(h.rows).toEqual([{ actor_type: 'system', reason: 'hold_expired' }]);
  });

  it('batas hold: hold_expires_at <= sekarang berarti kedaluwarsa', () => {
    const t = new Date('2026-12-01T00:00:00Z');
    expect(isDue({ status: 'PENDING', hold_expires_at: t }, t)).toBe(true);
    expect(isDue({ status: 'PENDING', hold_expires_at: new Date(t.getTime() + 1) }, t)).toBe(false);
    expect(isDue({ status: 'TICKETED', hold_expires_at: t }, t)).toBe(false);
  });

  it('sapu hold idempoten: dua kali berturut-turut mengembalikan kursi sekali', async () => {
    const [d] = await directs(1);
    const d0 = await seats(d);
    await book([d], guest());
    await setOffset(16);
    const n = await now();
    expect(await sweepHolds(n)).toBe(1);
    expect(await sweepHolds(n)).toBe(0);
    expect(await seats(d)).toBe(d0);
  });

  it('status lain: bayar/batal ditolak INVALID_STATE; TICKETED bayar idempoten', async () => {
    const [d] = await directs(1);
    const ctx = guest();
    const bk = await book([d], ctx);
    const c = withAccess(ctx, bk.id);
    await fillPassengers(bk.id, c);
    await pay(bk.id, 'platform_balance', c);
    expect(await code(cancelBooking(bk.id, c))).toBe('INVALID_STATE');
    expect(await code(fillPassengers(bk.id, c))).toBe('INVALID_STATE');
    expect(await code(paymentOptions(bk.id, c))).toBe('INVALID_STATE');
    for (const st of ['REFUND_REQUESTED', 'REFUNDED', 'CANCELLED']) {
      await pool().query('UPDATE bookings SET status = $1', [st]);
      expect(await code(pay(bk.id, 'card', c))).toBe('INVALID_STATE');
      expect(await code(cancelBooking(bk.id, c))).toBe('INVALID_STATE');
    }
  });
});

describe('kepemilikan (FR-A8)', () => {
  it('pesanan milik orang lain: 404 pada semua aksi', async () => {
    const [d] = await directs(1);
    const owner = guest();
    const bk = await book([d], owner);
    const other = guest();
    for (const act of [() => getBooking(bk.id, other), () => pay(bk.id, 'card', other), () => cancelBooking(bk.id, other), () => paymentOptions(bk.id, other), () => fillPassengers(bk.id, other)])
      expect(await code(act())).toBe('NOT_FOUND');
    expect(await code(getBooking('00000000-0000-4000-8000-000000000000', other))).toBe('NOT_FOUND');
    expect(await code(getBooking(bk.id, withAccess(owner, bk.id)))).toBe('ok');
  });

  it('user login memiliki pesanannya tanpa cookie akses; batas PENDING per user', async () => {
    const ids = await directs(4);
    const u = await seedUser();
    const bk = await book([ids[0]], u);
    expect(await code(getBooking(bk.id, u))).toBe('ok');
    expect(await code(getBooking(bk.id, { ...u, userId: '00000000-0000-4000-8000-000000000009' }))).toBe('NOT_FOUND');
    await book([ids[1]], u);
    await book([ids[2]], u);
    expect(await code(book([ids[3]], u))).toBe('TOO_MANY_PENDING');
  });
});

describe('quote', () => {
  it('quote sama dengan total pesanan dan memakai satu fungsi harga', async () => {
    const [[a, b]] = await chains(1);
    const counts = { adult: 2, child: 1, infant: 1 };
    const q = await quote({ itineraries: [{ trip: 'outbound', flight_ids: [a, b] }], passengers: counts, currency: 'EUR' });
    const bk = await book([a, b], guest(), counts, 'EUR');
    expect(bk.price).toEqual(q.price);
    expect(bk.price.service_fee.amount).toBe(Math.round(300 * 3 * 2 * 0.92)); // 3 non-bayi x 2 segmen
  });
  it('rantai tidak sah ditolak (AC-16)', async () => {
    const [a] = await directs(1);
    const [[, b]] = await chains(1);
    const err = await quote({ itineraries: [{ trip: 'outbound', flight_ids: [b, a] }], passengers: { adult: 1, child: 0, infant: 0 }, currency: 'USD' }).catch((e) => e);
    expect(err.code).toBe('VALIDATION_FAILED');
    expect(await code(quote({ itineraries: [{ trip: 'outbound', flight_ids: [a] }], passengers: { adult: 1, child: 0, infant: 2 }, currency: 'USD' }))).toBe('VALIDATION_FAILED');
    expect(await code(quote({ itineraries: [{ trip: 'outbound', flight_ids: ['00000000-0000-4000-8000-000000000000'] }], passengers: { adult: 1, child: 0, infant: 0 }, currency: 'USD' }))).toBe('NOT_FOUND');
  });
});

