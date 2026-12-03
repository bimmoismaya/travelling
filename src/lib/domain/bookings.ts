// Satu-satunya service pesanan: semua perubahan status lewat transition(), selalu dalam transaksi
// dan selalu menulis booking_status_history. Aturan konkurensi: AGENTS.md bagian 4.
import { randomInt } from 'node:crypto';
import type pg from 'pg';
import { AppError } from '../errors';
import { pool, tx, type Q } from '../db';
import { now as clockNow } from '../clock';
import { advisoryLock } from '../lock';
import { qaMode } from '../env';
import { isBugActive } from '../bugs';
import { refundTerms } from './refund';
import { loadFlights } from './flights';
import { isInternational, validateItineraries, type ItineraryInput, type Segment } from './itinerary';
import { validateComposition, validateContact, validatePassengers, type ContactInput, type PassengerInput } from './passengers';
import { computeQuote, localDate, METHODS, paymentTotals, priceRefDate, priceRows, type Counts, type Fx, type Method } from './pricing';

export type Ctx = { userId: string | null; accessIds: string[]; guestId: string | null };
type Actor = { type: 'user' | 'guest' | 'admin' | 'system'; id: string | null };
type Status = 'PENDING' | 'TICKETED' | 'EXPIRED' | 'CANCELLED' | 'REFUND_REQUESTED' | 'REFUNDED';

const HOLD_MS = 15 * 60_000;
const PENDING_LIMIT = 3;
const PNR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // tanpa 0, O, 1, I
const EXPIRED = Symbol('expired');

const actorOf = (ctx: Ctx): Actor => (ctx.userId ? { type: 'user', id: ctx.userId } : { type: 'guest', id: null });
const money = (amount: number, currency: string) => ({ amount, currency });

// ---------- util ----------
export async function fxFor(q: Q, currency: string): Promise<Fx> {
  const r = await q.query('SELECT rate::text AS rate, minor_units FROM fx_rates WHERE quote = $1', [currency]);
  if (!r.rows[0]) throw new AppError('VALIDATION_FAILED', 'invalid_currency', { field: 'currency', reason: 'invalid_currency' });
  return r.rows[0];
}

export async function refDate(q: Q, now: Date): Promise<string> {
  const r = await q.query("SELECT to_char(seed_base_date, 'YYYY-MM-DD') AS d FROM qa_settings WHERE id = 1");
  if (!r.rows[0].d) throw new AppError('INTERNAL_ERROR', 'Database belum di-seed');
  return priceRefDate(r.rows[0].d, process.env.DYNAMIC_PRICING === 'true', now);
}

export const isDue = (b: { status: Status; hold_expires_at: Date }, now: Date) =>
  b.status === 'EXPIRED' || (b.status === 'PENDING' && b.hold_expires_at.getTime() <= now.getTime());

function assertOwner(b: { id: string; user_id: string | null } | undefined, ctx: Ctx): asserts b {
  if (!b || !((ctx.userId && b.user_id === ctx.userId) || ctx.accessIds.includes(b.id)))
    throw new AppError('NOT_FOUND', 'Pesanan tidak ditemukan');
}

/** Ubah status di bawah kunci baris; satu-satunya jalur perubahan status. */
async function transition(c: pg.PoolClient, id: string, from: Status, to: Status, actor: Actor, reason: string | null = null) {
  const r = await c.query('UPDATE bookings SET status = $3 WHERE id = $1 AND status = $2', [id, from, to]);
  if (r.rowCount !== 1) throw new AppError('INVALID_STATE', 'Status pesanan berubah');
  await c.query(
    `INSERT INTO booking_status_history (booking_id, from_status, to_status, actor_type, actor_id, reason)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, from, to, actor.type, actor.id, reason],
  );
}

/** Kembalikan kursi: kunci penerbangan berurutan id, lalu tambah. Panggil hanya dari transisi yang menang. */
async function releaseSeats(c: pg.PoolClient, bookingIds: string[]) {
  await c.query(
    `SELECT id FROM flights WHERE id IN (SELECT flight_id FROM booking_segments WHERE booking_id = ANY($1::uuid[]))
     ORDER BY id FOR UPDATE`,
    [bookingIds],
  );
  await c.query(
    `UPDATE flights f SET seats_left = f.seats_left + r.seats
     FROM (SELECT flight_id, sum(seats)::int AS seats FROM booking_segments WHERE booking_id = ANY($1::uuid[]) GROUP BY flight_id) r
     WHERE f.id = r.flight_id`,
    [bookingIds],
  );
}

async function expireBooking(c: pg.PoolClient, b: { id: string; status: Status }) {
  if (b.status !== 'PENDING') return; // sudah EXPIRED: kursi sudah kembali
  await transition(c, b.id, 'PENDING', 'EXPIRED', { type: 'system', id: null }, 'hold_expired');
  await releaseSeats(c, [b.id]);
}

/** Sapu hold kedaluwarsa (malas, transaksi sendiri). SKIP LOCKED: baris yang sedang dikunci bayar/batal dilewati. */
export async function sweepHolds(now: Date): Promise<number> {
  let total = 0;
  for (;;) {
    const n = await tx(async (c) => {
      // INTENTIONAL-BUG: race_seat_double_release (tanpa kunci baris dan tanpa penjaga status)
      const bug = isBugActive('race_seat_double_release');
      const ids = (
        await c.query(
          `SELECT id FROM bookings WHERE status = 'PENDING' AND hold_expires_at <= $1
           ORDER BY id ${bug ? '' : 'FOR UPDATE SKIP LOCKED'} LIMIT 500`,
          [now],
        )
      ).rows.map((r) => r.id as string);
      if (!ids.length) return 0;
      if (bug) await c.query('SELECT pg_sleep(0.3)');
      await c.query(`UPDATE bookings SET status = 'EXPIRED' WHERE id = ANY($1::uuid[]) ${bug ? '' : "AND status = 'PENDING'"}`, [ids]);
      await c.query(
        `INSERT INTO booking_status_history (booking_id, from_status, to_status, actor_type, reason)
         SELECT id, 'PENDING', 'EXPIRED', 'system', 'hold_expired' FROM unnest($1::uuid[]) AS id`,
        [ids],
      );
      await releaseSeats(c, ids);
      return ids.length;
    });
    total += n;
    if (n < 500) return total;
  }
}

/** Kunci baris pesanan, cek kepemilikan, jalankan fn. fn mengembalikan EXPIRED setelah mengedaluwarsakan: commit lalu 410. */
async function locked<T>(id: string, ctx: Ctx, fn: (c: pg.PoolClient, b: any) => Promise<T | typeof EXPIRED>, lock = true): Promise<T> {
  const out = await tx(async (c) => {
    const b = (await c.query(`SELECT * FROM bookings WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0];
    assertOwner(b, ctx);
    return fn(c, b);
  });
  if (out === EXPIRED) throw new AppError('HOLD_EXPIRED', 'Waktu tahan pesanan habis');
  return out;
}

// ---------- quote ----------
export type QuoteInput = { itineraries: ItineraryInput[]; passengers: Counts; currency: string };

export async function quoteItineraries(q: Q, input: QuoteInput, now: Date, checkSeats: boolean) {
  validateComposition(input.passengers);
  const ids = [...new Set(input.itineraries.flatMap((i) => i.flight_ids))];
  const flights = await loadFlights(q, ids);
  const segments = validateItineraries(input.itineraries, flights, now);
  const needed = input.passengers.adult + input.passengers.child;
  if (checkSeats) {
    for (const s of segments)
      if (s.flight.seats_left < needed) throw new AppError('SOLD_OUT', 'Kursi tidak cukup', { flight_id: s.flight.id, seats_left: s.flight.seats_left, needed });
  }
  const fx = await fxFor(q, input.currency);
  const quote = computeQuote({
    segments: segments.map((s) => ({ base_price: s.flight.base_price, depart_at: s.flight.depart_at, origin_tz: s.flight.origin.tz })),
    counts: input.passengers, fx, refDate: await refDate(q, now),
  });
  return { segments, fx, quote, needed, international: isInternational(segments) };
}

const priceView = (rows: ReturnType<typeof priceRows>, cur: string) => ({
  fare_subtotal: money(rows.fare_subtotal, cur), tax: money(rows.tax, cur), service_fee: money(rows.service_fee, cur),
  platform_fee: money(rows.platform_fee, cur), rounding: money(rows.rounding, cur), total: money(rows.total, cur),
});

export async function quote(input: QuoteInput) {
  const now = await clockNow();
  const r = await quoteItineraries(pool(), input, now, true);
  return {
    currency: input.currency, fx_rate: r.fx.rate, passenger_counts: input.passengers, is_international: r.international,
    price: priceView(r.quote.rows, input.currency), total: money(r.quote.total_amount, input.currency),
  };
}

// ---------- pembuatan pesanan ----------
const pnr = () => Array.from({ length: 6 }, () => PNR_ALPHABET[randomInt(PNR_ALPHABET.length)]).join('');

function snapshot(s: Segment) {
  const f = s.flight;
  return {
    flight_id: f.id, flight_no: f.flight_no, airline: f.airline,
    origin: { iata: f.origin.iata, city: f.origin.city, tz: f.origin.tz, country: f.origin.country },
    destination: { iata: f.destination.iata, city: f.destination.city, tz: f.destination.tz, country: f.destination.country },
    depart_at: f.depart_at.toISOString(), arrive_at: f.arrive_at.toISOString(), cabin: f.cabin, baggage_kg: f.baggage_kg,
  };
}

/** Tahan kursi per segmen, urut id penerbangan; satu gagal = batalkan seluruh transaksi. */
async function holdSeats(c: pg.PoolClient, segments: Segment[], seats: number) {
  const ids = [...new Set(segments.map((s) => s.flight.id))].sort();
  for (const id of ids) {
    // INTENTIONAL-BUG: race_oversell (baca lalu tulis, bukan pengurangan atomik bersyarat)
    if (isBugActive('race_oversell')) {
      const left = (await c.query('SELECT seats_left FROM flights WHERE id = $1', [id])).rows[0]?.seats_left ?? 0;
      if (left < seats) throw new AppError('SOLD_OUT', 'Kursi tidak cukup', { flight_id: id, seats_left: left, needed: seats });
      await c.query('SELECT pg_sleep(0.05)');
      await c.query('UPDATE flights SET seats_left = $2 WHERE id = $1', [id, left - seats]);
      continue;
    }
    const r = await c.query('UPDATE flights SET seats_left = seats_left - $2 WHERE id = $1 AND seats_left >= $2', [id, seats]);
    if (r.rowCount === 0) {
      const left = (await c.query('SELECT seats_left FROM flights WHERE id = $1', [id])).rows[0]?.seats_left ?? 0;
      throw new AppError('SOLD_OUT', 'Kursi tidak cukup', { flight_id: id, seats_left: left, needed: seats });
    }
  }
}

export async function createBooking(input: QuoteInput & { quoted_total: { amount: number; currency: string } }, ctx: Ctx) {
  const now = await clockNow();
  await sweepHolds(now);
  const ownerKey = ctx.userId ? `user:${ctx.userId}` : `guest:${ctx.guestId}`;
  if (!ctx.userId && !ctx.guestId) throw new AppError('VALIDATION_FAILED', 'guest_id wajib', { field: 'guest_id', reason: 'missing_guest' });

  for (let attempt = 0; ; attempt++) {
    try {
      return await tx(async (c) => {
        // INTENTIONAL-BUG: race_pending_limit (tanpa kunci advisory)
        if (!isBugActive('race_pending_limit')) await advisoryLock(c, 'owner', ownerKey);
        const pending = (
          await c.query(
            `SELECT count(*) AS n FROM bookings WHERE status = 'PENDING' AND hold_expires_at > $1
             AND ${ctx.userId ? 'user_id = $2' : 'user_id IS NULL AND guest_id = $2'}`,
            [now, ctx.userId ?? ctx.guestId],
          )
        ).rows[0].n;
        if (pending >= PENDING_LIMIT) throw new AppError('TOO_MANY_PENDING', 'Terlalu banyak pesanan menunggu', { limit: PENDING_LIMIT });
        if (isBugActive('race_pending_limit')) await c.query('SELECT pg_sleep(0.05)');

        const r = await quoteItineraries(c, input, now, false);
        if (input.quoted_total.currency !== input.currency)
          throw new AppError('VALIDATION_FAILED', 'currency_mismatch', { field: 'quoted_total.currency', reason: 'currency_mismatch' });
        // Drift (FR-Q3): tanpa state. Total klien = total asli -> PRICE_CHANGED dengan total drift; = total drift -> diterima.
        // shortcut: price_breakdown tetap harga asli (tanpa baris selisih), upgrade bila drift perlu tampil di rincian.
        let total = r.quote.total_amount;
        const drift = qaMode() ? Number((await c.query('SELECT price_drift_pct::float AS d FROM qa_settings WHERE id = 1')).rows[0].d) : 0;
        if (drift !== 0) total = Math.round(total * (1 + drift / 100));
        if (total !== input.quoted_total.amount)
          throw new AppError('PRICE_CHANGED', 'Harga berubah', { new_total: money(total, input.currency), quoted_total: input.quoted_total });

        await holdSeats(c, r.segments, r.needed);

        const p = input.passengers;
        const b = (
          await c.query(
            `INSERT INTO bookings (user_id, guest_id, pnr, trip_type, adult_count, child_count, infant_count, is_international,
                                   currency, fx_rate, price_breakdown, total_amount, hold_expires_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
            [ctx.userId, ctx.userId ? null : ctx.guestId, pnr(), input.itineraries.length === 2 ? 'round_trip' : 'one_way', p.adult, p.child, p.infant,
              r.international, input.currency, r.fx.rate, r.quote.breakdown, total, new Date(now.getTime() + HOLD_MS)],
          )
        ).rows[0].id as string;
        for (const s of r.segments) {
          await c.query(
            `INSERT INTO booking_segments (booking_id, flight_id, trip, position, seats, fare_usd_cents, flight_snapshot)
             VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [b, s.flight.id, s.trip, s.position, r.needed, r.quote.segment_fares[s.position - 1], snapshot(s)],
          );
        }
        await c.query(
          `INSERT INTO booking_status_history (booking_id, to_status, actor_type, actor_id) VALUES ($1, 'PENDING', $2, $3)`,
          [b, actorOf(ctx).type, actorOf(ctx).id],
        );
        return bookingView(c, b, now);
      });
    } catch (e) {
      // Tabrakan PNR membatalkan transaksi: ulang seluruhnya.
      if ((e as { code?: string; constraint?: string }).constraint === 'bookings_pnr_key' && attempt < 5) continue;
      throw e;
    }
  }
}

// ---------- tampilan ----------
export async function bookingView(q: Q, id: string, now: Date) {
  const b = (
    await q.query(
      `SELECT b.*, fx.minor_units FROM bookings b JOIN fx_rates fx ON fx.quote = b.currency WHERE b.id = $1`,
      [id],
    )
  ).rows[0];
  const segs = (await q.query('SELECT * FROM booking_segments WHERE booking_id = $1 ORDER BY position', [id])).rows;
  const pax = (await q.query('SELECT * FROM passengers WHERE booking_id = $1 ORDER BY position', [id])).rows;
  const pay = (await q.query('SELECT * FROM payments WHERE booking_id = $1 ORDER BY created_at, id LIMIT 1', [id])).rows[0];
  const fx: Fx = { rate: b.fx_rate, minor_units: b.minor_units };
  const cur = b.currency as string;

  const layovers = segs.map((s, i) =>
    i > 0 && segs[i - 1].trip === s.trip
      ? Math.round((Date.parse(s.flight_snapshot.depart_at) - Date.parse(segs[i - 1].flight_snapshot.arrive_at)) / 60_000)
      : null,
  );
  return {
    id: b.id, pnr: b.pnr, status: b.status as Status, trip_type: b.trip_type, hold_expires_at: b.hold_expires_at.toISOString(),
    currency: cur, fx_rate: b.fx_rate, passenger_counts: { adult: b.adult_count, child: b.child_count, infant: b.infant_count },
    is_international: b.is_international,
    segments: segs.map((s, i) => {
      const f = s.flight_snapshot;
      return {
        position: s.position, trip: s.trip, seats: s.seats, layover_min: layovers[i],
        flight: {
          id: f.flight_id, flight_no: f.flight_no, airline: f.airline,
          origin: { iata: f.origin.iata, city: f.origin.city, tz: f.origin.tz },
          destination: { iata: f.destination.iata, city: f.destination.city, tz: f.destination.tz },
          depart_at: f.depart_at, arrive_at: f.arrive_at, cabin: f.cabin, baggage_kg: f.baggage_kg,
        },
      };
    }),
    contact: b.contact_email ? { email: b.contact_email, phone: b.contact_phone } : null,
    passengers: pax.map((p) => ({
      position: p.position, type: p.type, first_name: p.first_name, last_name: p.last_name, dob: p.dob instanceof Date ? p.dob.toISOString().slice(0, 10) : p.dob,
      nationality: p.nationality, passport_masked: p.passport_last4 ? `****${p.passport_last4}` : null, ticket_number: p.ticket_number,
    })),
    price: priceView(priceRows(b.price_breakdown, fx), cur),
    payment: pay && {
      method: pay.method, status: pay.status, amount: money(pay.amount, cur), surcharge_amount: money(pay.surcharge_amount, cur),
      paid_at: pay.paid_at.toISOString(), refund_percent: pay.refund_percent, refund_amount: pay.refund_amount === null ? null : money(pay.refund_amount, cur),
      refunded_at: pay.refunded_at ? pay.refunded_at.toISOString() : null,
    },
    refund: b.refund_requested_at && pay
      ? { reason: b.refund_reason, requested_at: b.refund_requested_at.toISOString(), percent: pay.refund_percent, amount: money(pay.refund_amount, cur) }
      : null,
    refund_decision_reason: (b.refund_decision_reason as string | null) ?? null, // alasan tolak terakhir; kosong setelah pengajuan baru
    has_departed: segs.length > 0 && Date.parse(segs[0].flight_snapshot.depart_at) <= now.getTime(),
    created_at: b.created_at.toISOString(),
  };
}

/** GET pesanan: kedaluwarsakan malas bila hold habis, tetap 200. */
export async function getBooking(id: string, ctx: Ctx) {
  const now = await clockNow();
  const head = (await pool().query('SELECT id, user_id, status, hold_expires_at FROM bookings WHERE id = $1', [id])).rows[0];
  // INTENTIONAL-BUG: idor_booking
  if (isBugActive('idor_booking') && head) ctx = { ...ctx, accessIds: [...ctx.accessIds, id] };
  assertOwner(head, ctx);
  if (isDue(head, now) && head.status === 'PENDING') {
    await tx(async (c) => {
      const b = (await c.query('SELECT id, status, hold_expires_at FROM bookings WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (isDue(b, now)) await expireBooking(c, b);
    });
  }
  return bookingView(pool(), id, now);
}

// ---------- penumpang ----------
export async function setPassengers(id: string, body: { contact: ContactInput; passengers: PassengerInput[] }, ctx: Ctx) {
  const now = await clockNow();
  return locked(id, ctx, async (c, b) => {
    if (isDue(b, now)) {
      await expireBooking(c, b);
      return EXPIRED;
    }
    if (b.status !== 'PENDING') throw new AppError('INVALID_STATE', 'Status pesanan tidak mengizinkan');
    const segs = (await c.query('SELECT flight_snapshot FROM booking_segments WHERE booking_id = $1 ORDER BY position', [id])).rows;
    const last = segs.at(-1).flight_snapshot;
    const contact = validateContact(body.contact);
    const list = validatePassengers(body.passengers, {
      counts: { adult: b.adult_count, child: b.child_count, infant: b.infant_count }, isInternational: b.is_international, now,
      lastDepartDate: localDate(new Date(last.depart_at), last.origin.tz),
      lastArriveDate: localDate(new Date(last.arrive_at), last.destination.tz),
    });
    await c.query('DELETE FROM passengers WHERE booking_id = $1', [id]);
    for (const [i, p] of list.entries()) {
      await c.query(
        `INSERT INTO passengers (booking_id, position, type, first_name, last_name, dob, nationality, passport_number, passport_expires, passport_country)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [id, i + 1, p.type, p.first_name, p.last_name, p.dob, p.nationality, p.passport?.number ?? null, p.passport?.expires ?? null, p.passport?.country?.toUpperCase() ?? null],
      );
    }
    await c.query('UPDATE bookings SET contact_email = $2, contact_phone = $3 WHERE id = $1', [id, contact.email, contact.phone]);
    return bookingView(c, id, now);
  });
}

// ---------- opsi bayar, bayar, batal ----------
const METHOD_NAMES: Record<Method, string> = { platform_balance: 'Saldo Platform', card: 'Kartu', bank_transfer: 'Transfer bank', ewallet: 'E-wallet' };

export async function paymentOptions(id: string, ctx: Ctx) {
  const now = await clockNow();
  return locked(id, ctx, async (c, b) => {
    if (isDue(b, now)) {
      await expireBooking(c, b);
      return EXPIRED;
    }
    if (b.status !== 'PENDING') throw new AppError('INVALID_STATE', 'Status pesanan tidak mengizinkan');
    const fx: Fx = { rate: b.fx_rate, minor_units: (await fxFor(c, b.currency)).minor_units };
    const t0 = b.price_breakdown.total_usd as number;
    return {
      booking_id: id, currency: b.currency, booking_total: money(b.total_amount, b.currency),
      options: METHODS.map((m) => {
        const p = paymentTotals(t0, fx, m);
        return { method: m, name: METHOD_NAMES[m], surcharge: money(p.surcharge, b.currency), total_to_pay: money(p.total_to_pay, b.currency), default: m === 'platform_balance' };
      }),
    };
  });
}

export async function pay(id: string, method: Method, ctx: Ctx) {
  if (!METHODS.includes(method)) throw new AppError('VALIDATION_FAILED', 'invalid_method', { field: 'method', reason: 'invalid_method' });
  const now = await clockNow();
  // INTENTIONAL-BUG: double_pay (tanpa kunci baris saat bayar)
  const bugPay = isBugActive('double_pay');
  return locked(id, ctx, async (c, b) => {
    if (b.status === 'TICKETED') return bookingView(c, id, now); // idempoten: pembayaran yang ada, abaikan method baru
    // INTENTIONAL-BUG: expired_payable
    if (isDue(b, now) && !isBugActive('expired_payable')) {
      await expireBooking(c, b);
      return EXPIRED;
    }
    if (bugPay) await c.query('SELECT pg_sleep(0.1)'); // melebarkan jendela balapan
    if (b.status !== 'PENDING') throw new AppError('INVALID_STATE', 'Status pesanan tidak mengizinkan');
    const count = (await c.query('SELECT count(*) AS n FROM passengers WHERE booking_id = $1', [id])).rows[0].n as number;
    const missing = [!b.contact_email && 'contact', count !== b.adult_count + b.child_count + b.infant_count && 'passengers'].filter(Boolean);
    if (missing.length) throw new AppError('PASSENGERS_INCOMPLETE', 'Data belum lengkap', { missing });

    const fx: Fx = { rate: b.fx_rate, minor_units: (await fxFor(c, b.currency)).minor_units };
    const paid = paymentTotals(b.price_breakdown.total_usd, fx, method);
    await c.query(
      `INSERT INTO payments (booking_id, status, method, amount, surcharge_amount, currency, fx_rate, paid_at)
       VALUES ($1, 'paid', $2, $3, $4, $5, $6, $7)`,
      [id, method, paid.total_to_pay, paid.surcharge, b.currency, b.fx_rate, now],
    );
    await c.query(
      `UPDATE passengers SET ticket_number = '999' || lpad(nextval('ticket_number_seq')::text, 10, '0') WHERE booking_id = $1`,
      [id],
    );
    if (bugPay) {
      // Tanpa penjaga status: panggilan serentak sama-sama lolos.
      await c.query(`UPDATE bookings SET status = 'TICKETED' WHERE id = $1`, [id]);
      await c.query(`INSERT INTO booking_status_history (booking_id, from_status, to_status, actor_type, actor_id) VALUES ($1, 'PENDING', 'TICKETED', $2, $3)`, [id, actorOf(ctx).type, actorOf(ctx).id]);
    } else {
      await transition(c, id, 'PENDING', 'TICKETED', actorOf(ctx));
    }
    return bookingView(c, id, now);
  }, !bugPay);
}

export async function cancelBooking(id: string, ctx: Ctx) {
  const now = await clockNow();
  return locked(id, ctx, async (c, b) => {
    if (isDue(b, now)) {
      await expireBooking(c, b);
      return EXPIRED;
    }
    if (b.status !== 'PENDING') throw new AppError('INVALID_STATE', 'Status pesanan tidak mengizinkan');
    await transition(c, id, 'PENDING', 'CANCELLED', actorOf(ctx));
    // INTENTIONAL-BUG: seat_leak_cancel
    if (!isBugActive('seat_leak_cancel')) await releaseSeats(c, [id]);
    return bookingView(c, id, now);
  });
}


// ---------- refund ----------
const adminActor = (id: string): Actor => ({ type: 'admin', id });

export async function requestRefund(id: string, reason: string, ctx: Ctx) {
  const now = await clockNow();
  return locked(id, ctx, async (c, b) => {
    if (isDue(b, now)) {
      await expireBooking(c, b);
      return EXPIRED;
    }
    if (b.status !== 'TICKETED') throw new AppError('INVALID_STATE', 'Status pesanan tidak mengizinkan');
    const first = (await c.query('SELECT flight_snapshot FROM booking_segments WHERE booking_id = $1 ORDER BY position LIMIT 1', [id])).rows[0].flight_snapshot;
    // INTENTIONAL-BUG: refund_includes_surcharge (dasar nominal = total bayar, bukan total pesanan)
    const base = isBugActive('refund_includes_surcharge')
      ? Number((await c.query('SELECT amount FROM payments WHERE booking_id = $1 ORDER BY created_at, id LIMIT 1', [id])).rows[0].amount)
      : Number(b.total_amount);
    const t = refundTerms(new Date(first.depart_at), base, now);
    await transition(c, id, 'TICKETED', 'REFUND_REQUESTED', actorOf(ctx), reason);
    await c.query('UPDATE bookings SET refund_reason = $2, refund_requested_at = $3, refund_decision_reason = NULL WHERE id = $1', [id, reason, now]);
    await c.query(
      `UPDATE payments SET refund_percent = $2, refund_amount = $3 WHERE id = (SELECT id FROM payments WHERE booking_id = $1 ORDER BY created_at, id LIMIT 1)`,
      [id, t.percent, t.amount],
    );
    return bookingView(c, id, now);
  });
}

/** Keputusan admin atas REFUND_REQUESTED. Kunci baris menentukan pemenang; kursi kembali hanya oleh pemenang setuju. */
export async function decideRefund(id: string, adminId: string, decision: { approve: true } | { approve: false; reason: string }) {
  const now = await clockNow();
  return tx(async (c) => {
    const b = (await c.query('SELECT * FROM bookings WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!b) throw new AppError('NOT_FOUND', 'Pesanan tidak ditemukan');
    if (b.status !== 'REFUND_REQUESTED') throw new AppError('INVALID_STATE', 'Status pesanan tidak mengizinkan');
    const pay = (await c.query('SELECT id, refund_percent, refund_amount FROM payments WHERE booking_id = $1 ORDER BY created_at, id LIMIT 1', [id])).rows[0];
    if (decision.approve) {
      await transition(c, id, 'REFUND_REQUESTED', 'REFUNDED', adminActor(adminId));
      // INTENTIONAL-BUG: refund_no_seat
      if (!isBugActive('refund_no_seat')) await releaseSeats(c, [id]);
      await c.query(`UPDATE payments SET status = 'refunded', refunded_at = $2 WHERE id = $1`, [pay.id, now]);
    } else {
      await transition(c, id, 'REFUND_REQUESTED', 'TICKETED', adminActor(adminId), decision.reason);
      await c.query('UPDATE bookings SET refund_reason = NULL, refund_requested_at = NULL, refund_decision_reason = $2 WHERE id = $1', [id, decision.reason]);
      await c.query('UPDATE payments SET refund_percent = NULL, refund_amount = NULL WHERE id = $1', [pay.id]);
    }
    await c.query(
      `INSERT INTO audit_logs (actor_id, action, entity, entity_id, diff) VALUES ($1, $2, 'booking', $3, $4)`,
      [adminId, decision.approve ? 'refund.approve' : 'refund.reject', id,
        { percent: pay.refund_percent, amount: pay.refund_amount, ...(decision.approve ? {} : { reason: decision.reason }) }],
    );
    return bookingView(c, id, now);
  });
}

// ---------- admin ----------
export async function adminBooking(id: string) {
  const now = await clockNow();
  if (!(await pool().query('SELECT 1 FROM bookings WHERE id = $1', [id])).rowCount) throw new AppError('NOT_FOUND', 'Pesanan tidak ditemukan');
  const history = (await pool().query(
    'SELECT from_status, to_status, actor_type, reason, created_at FROM booking_status_history WHERE booking_id = $1 ORDER BY created_at, id', [id],
  )).rows.map((h) => ({ ...h, created_at: h.created_at.toISOString() }));
  return { ...(await bookingView(pool(), id, now)), history };
}

/** Daftar pesanan: semua (admin) atau milik satu user (/me/bookings). */
export async function adminList(f: { status?: Status; q?: string; userId?: string; page: number; page_size: number }) {
  const now = await clockNow();
  const where: string[] = [];
  const args: unknown[] = [];
  if (f.userId) where.push(`user_id = $${args.push(f.userId)}`);
  if (f.status) where.push(`status = $${args.push(f.status)}`);
  if (f.q) where.push(`(pnr ILIKE $${args.push(`%${f.q.replace(/[\\%_]/g, '\\$&')}%`)} OR contact_email ILIKE $${args.length})`);
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = (await pool().query(`SELECT count(*)::int AS n FROM bookings ${w}`, args)).rows[0].n as number;
  const rows = (await pool().query(
    `SELECT id, pnr, status, trip_type, total_amount, currency, contact_email, user_id, created_at FROM bookings ${w}
     ORDER BY created_at DESC, id LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
    [...args, f.page_size, (f.page - 1) * f.page_size],
  )).rows;
  const segs = (await pool().query(
    'SELECT booking_id, trip, flight_snapshot FROM booking_segments WHERE booking_id = ANY($1::uuid[]) ORDER BY booking_id, position', [rows.map((r) => r.id)],
  )).rows;
  const items = rows.map((r) => {
    const s = segs.filter((x) => x.booking_id === r.id);
    const route = ['outbound', 'return']
      .map((t) => {
        const l = s.filter((x) => x.trip === t).map((x) => x.flight_snapshot);
        return l.length ? [l[0].origin.iata, ...l.map((x) => x.destination.iata)].join('-') : null;
      })
      .filter(Boolean).join('/');
    return {
      id: r.id, pnr: r.pnr, status: r.status as Status, trip_type: r.trip_type, route, depart_at: s[0].flight_snapshot.depart_at,
      total: money(Number(r.total_amount), r.currency), has_departed: Date.parse(s[0].flight_snapshot.depart_at) <= now.getTime(),
      created_at: r.created_at.toISOString(), contact_email: r.contact_email, owner: r.user_id ? 'user' : 'guest',
    };
  });
  return { items, page: f.page, page_size: f.page_size, total };
}

// ---------- e-ticket ----------
/** FR-T1: hanya TICKETED dan REFUND_REQUESTED. Paspor selalu dimasking (sudah di bookingView). */
export async function ticketView(id: string, ctx: Ctx) {
  const b = await getBooking(id, ctx);
  if (b.status !== 'TICKETED' && b.status !== 'REFUND_REQUESTED') throw new AppError('INVALID_STATE', 'Tiket belum tersedia');
  const p = b.payment!;
  return {
    pnr: b.pnr, status: b.status, watermark: 'TEST ONLY', has_departed: b.has_departed,
    passengers: b.passengers.map((x) => ({ name: `${x.first_name} ${x.last_name}`, type: x.type, ticket_number: x.ticket_number, passport_masked: x.passport_masked })),
    segments: b.segments, price: b.price, payment_method: p.method, surcharge_amount: p.surcharge_amount, total_paid: p.amount,
  };
}
