// Tiap bug katalog: perilaku benar saat BUGS kosong, perilaku salah saat bug hidup (AGENTS.md bagian 5).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/lib/db';
import { BUG_IDS, activeBugCount, isBugActive, type BugId } from '../src/lib/bugs';
import { cancelBooking, createBooking, decideRefund, getBooking, pay, quote, requestRefund, sweepHolds } from '../src/lib/domain/bookings';
import { searchFlights, type SearchInput } from '../src/lib/domain/search';
import { validateComposition } from '../src/lib/domain/passengers';
import { computeQuote, convert, methodSurchargeUsd } from '../src/lib/domain/pricing';
import { ONE, book, chains, clean, code, count, directs, ensureSeed, fillPassengers, guest, seats, setOffset, withAccess } from './helpers';

/** Hidupkan bug hanya selama fn. */
async function on<T>(id: BugId, fn: () => Promise<T> | T): Promise<T> {
  process.env.BUGS = id;
  try {
    return await fn();
  } finally {
    process.env.BUGS = '';
  }
}
const adminId = async () => (await pool().query("SELECT id FROM users WHERE email = 'admin@test.local'")).rows[0].id as string;
const q1 = (ids: string[], currency = 'USD') => quote({ itineraries: [{ trip: 'outbound', flight_ids: ids }], passengers: ONE, currency });
const search = (o: Partial<SearchInput>) =>
  searchFlights({ from: 'CGK', to: 'SIN', date: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10), passengers: ONE, cabin: 'economy', currency: 'IDR', leg: 'outbound', ...o });

async function ticketed(ids: string[], method: 'platform_balance' | 'card' = 'platform_balance') {
  const g = guest();
  const bk = await book(ids, g);
  const c = withAccess(g, bk.id);
  await fillPassengers(bk.id, c);
  await pay(bk.id, method, c);
  return { id: bk.id, c };
}

beforeAll(ensureSeed);
beforeEach(clean);
afterEach(() => {
  process.env.BUGS = '';
});
afterAll(clean);

describe('mekanisme', () => {
  it('default kosong; 18 ID; jumlah saja', () => {
    expect(BUG_IDS).toHaveLength(18);
    expect(activeBugCount()).toBe(0);
    process.env.BUGS = 'double_pay, tz_wrong ,tidak_ada';
    expect(isBugActive('double_pay')).toBe(true);
    expect(isBugActive('tz_wrong')).toBe(true);
    expect(activeBugCount()).toBe(2);
  });

  it('ID bug tidak muncul di UI (src/app) maupun pesan i18n', () => {
    const files: string[] = [];
    const walk = (d: string) => readdirSync(d).forEach((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : files.push(join(d, f))));
    walk('src/app');
    files.push('messages/id.json', 'messages/en.json');
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      for (const id of BUG_IDS) expect(text.includes(id), `${f} memuat ${id}`).toBe(false);
      expect(text).not.toContain('INTENTIONAL-BUG');
    }
  });
});

describe('infant_gt_adult', () => {
  const bad = { adult: 1, child: 0, infant: 2 };
  it('mati: ditolak; hidup: komposisi dan pesanan lolos', async () => {
    expect(() => validateComposition(bad)).toThrow();
    await on('infant_gt_adult', async () => {
      expect(() => validateComposition(bad)).not.toThrow();
      const [d] = await directs(1);
      const total = (await quote({ itineraries: [{ trip: 'outbound', flight_ids: [d] }], passengers: bad, currency: 'USD' })).total;
      const b = await createBooking({ itineraries: [{ trip: 'outbound', flight_ids: [d] }], passengers: bad, currency: 'USD', quoted_total: total }, guest());
      expect(b.status).toBe('PENDING');
    });
  });
});

describe('return_before_depart', () => {
  it('mati: pulang < tiba + 2 jam ditolak; hidup: diterima', async () => {
    const r = await pool().query(
      `SELECT a.id AS a, b.id AS b FROM flights a JOIN flights b ON b.origin_id = a.destination_id AND b.destination_id = a.origin_id AND b.cabin = a.cabin
       WHERE a.cabin = 'economy' AND a.depart_at > now() + interval '4 days' AND b.depart_at > a.depart_at AND b.depart_at < a.arrive_at + interval '110 minutes'
       ORDER BY a.depart_at, a.id, b.id LIMIT 1`,
    );
    expect(r.rows[0], 'data seed perlu pasangan pergi-pulang yang berdekatan').toBeTruthy();
    const input = { itineraries: [{ trip: 'outbound' as const, flight_ids: [r.rows[0].a] }, { trip: 'return' as const, flight_ids: [r.rows[0].b] }], passengers: ONE, currency: 'USD' };
    await expect(quote(input)).rejects.toMatchObject({ details: { reason: 'return_too_early' } });
    await on('return_before_depart', async () => expect((await quote(input)).total.amount).toBeGreaterThan(0));
  });
});

describe('sort_price_text', () => {
  it('mati: urut numerik; hidup: urut sebagai teks', async () => {
    const numeric = (r: Awaited<ReturnType<typeof search>>) => r.items.map((i) => i.price_from.amount);
    // Cari rute hub-ke-hub dan mata uang yang hasilnya memuat jumlah digit berbeda (teks beda urutan dari angka).
    const pairs = (await pool().query(`SELECT a.iata AS o, b.iata AS d FROM airports a, airports b WHERE a.is_hub AND b.is_hub AND a.id <> b.id ORDER BY a.iata, b.iata LIMIT 80`)).rows;
    let found = false;
    for (const p of pairs) {
      for (const currency of ['USD', 'JPY']) {
        const o = { from: p.o, to: p.d, currency };
        const good = numeric(await search(o));
        expect(good).toEqual([...good].sort((x, y) => x - y));
        if (new Set(good.map((n) => String(n).length)).size < 2) continue;
        expect(numeric(await on('sort_price_text', () => search(o)))).not.toEqual(good);
        found = true;
        break;
      }
      if (found) break;
    }
    expect(found, 'perlu hasil dengan jumlah digit berbeda').toBe(true);
  });
});

describe('tz_wrong', () => {
  it('mati: zona tujuan; hidup: zona asal', async () => {
    const r = await pool().query(`SELECT o.iata AS o, d.iata AS d, o.tz AS otz, d.tz AS dtz, to_char(f.depart_at AT TIME ZONE o.tz, 'YYYY-MM-DD') AS date
      FROM flights f JOIN airports o ON o.id = f.origin_id JOIN airports d ON d.id = f.destination_id
      WHERE f.depart_at > now() + interval '5 days' AND o.tz <> d.tz ORDER BY f.depart_at, f.id LIMIT 1`);
    const p = r.rows[0];
    const o = { from: p.o, to: p.d, date: p.date };
    expect((await search(o)).items[0].segments[0].destination.tz).toBe(p.dtz);
    expect((await on('tz_wrong', () => search(o))).items[0].segments[0].destination.tz).toBe(p.otz);
  });
});

describe('jpy_rounding', () => {
  const jpy = { rate: '150.00000000', minor_units: 0 };
  it('mati: setengah ke atas; hidup: dipotong', async () => {
    expect(convert(101, jpy)).toBe(152); // 151,5
    await on('jpy_rounding', () => expect(convert(101, jpy)).toBe(151));
    await on('jpy_rounding', () => expect(convert(100, { rate: '16000.00000000', minor_units: 0 })).toBe(16000));
  });
});

describe('seat_leak_cancel', () => {
  it('mati: kursi kembali; hidup: tetap tertahan', async () => {
    for (const bug of [false, true]) {
      await clean();
      const [d] = await directs(1);
      const g = guest();
      const bk = await book([d], g);
      const run = () => cancelBooking(bk.id, withAccess(g, bk.id));
      await (bug ? on('seat_leak_cancel', run) : run());
      expect(await seats(d)).toBe(bug ? 149 : 150);
    }
  });
});

describe('double_pay', () => {
  it('mati: satu payments; hidup: dua payments pada panggilan serentak', async () => {
    for (const bug of [false, true]) {
      await clean();
      const [d] = await directs(1);
      const g = guest();
      const bk = await book([d], g);
      const c = withAccess(g, bk.id);
      await fillPassengers(bk.id, c);
      const go = () => Promise.all([pay(bk.id, 'platform_balance', c), pay(bk.id, 'platform_balance', c)]);
      await (bug ? on('double_pay', go) : go());
      expect(await count('payments')).toBe(bug ? 2 : 1);
    }
  });
});

describe('layover_min_ignored', () => {
  it('mati: transit < 60 menit ditolak (quote dan pencarian); hidup: diterima', async () => {
    const r = await pool().query(
      `SELECT f1.id AS a, f2.id AS b, o.iata AS o, d.iata AS d, to_char(f1.depart_at AT TIME ZONE o.tz, 'YYYY-MM-DD') AS date
       FROM flights f1 JOIN airports h ON h.id = f1.destination_id AND h.is_hub
       JOIN flights f2 ON f2.origin_id = f1.destination_id AND f2.cabin = f1.cabin AND f2.destination_id <> f1.origin_id
         AND f2.depart_at BETWEEN f1.arrive_at + interval '20 minutes' AND f1.arrive_at + interval '50 minutes'
       JOIN airports o ON o.id = f1.origin_id JOIN airports d ON d.id = f2.destination_id
       WHERE f1.cabin = 'economy' AND f1.depart_at > now() + interval '4 days' AND f1.depart_at < now() + interval '25 days'
         AND NOT EXISTS (SELECT 1 FROM flights x WHERE x.origin_id = f1.origin_id AND x.destination_id = f2.destination_id AND x.cabin = 'economy')
       ORDER BY f1.depart_at, f1.id LIMIT 1`,
    );
    const p = r.rows[0];
    expect(p, 'perlu transit pendek di data seed').toBeTruthy();
    await expect(q1([p.a, p.b])).rejects.toMatchObject({ details: { reason: 'layover_too_short' } });
    const ids = (res: Awaited<ReturnType<typeof search>>) => res.items.map((i) => i.flight_ids.join());
    expect(ids(await search({ from: p.o, to: p.d, date: p.date }))).not.toContain(`${p.a},${p.b}`);
    await on('layover_min_ignored', async () => {
      expect((await q1([p.a, p.b])).total.amount).toBeGreaterThan(0);
      expect(ids(await search({ from: p.o, to: p.d, date: p.date }))).toContain(`${p.a},${p.b}`);
    });
  });
});

describe('harga', () => {
  const fx = { rate: '1', minor_units: 2 };
  const seg = (n: number) => Array.from({ length: n }, () => ({ base_price: 100_000, depart_at: new Date('2027-01-10T00:00:00Z'), origin_tz: 'UTC' }));
  const price = (n: number, base = 100_000) => computeQuote({ segments: seg(n).map((s) => ({ ...s, base_price: base })), counts: { adult: 2, child: 0, infant: 0 }, fx, refDate: '2026-12-01' });

  it('transit_fee_once: mati per segmen; hidup sekali', async () => {
    expect(price(3).breakdown.service_fee).toBe(300 * 2 * 3);
    await on('transit_fee_once', () => expect(price(3).breakdown.service_fee).toBe(300 * 2));
  });
  it('platform_fee_min_ignored: mati minimal USD 2,00; hidup tanpa minimum', async () => {
    expect(price(1, 100).breakdown.platform_fee).toBe(200);
    await on('platform_fee_min_ignored', () => expect(price(1, 100).breakdown.platform_fee).toBeLessThan(200));
  });
  it('surcharge_wrong_method: mati e-wallet 1,5%; hidup 2,9%', async () => {
    expect(methodSurchargeUsd('ewallet', 20000)).toBe(300);
    await on('surcharge_wrong_method', () => expect(methodSurchargeUsd('ewallet', 20000)).toBe(580));
    await on('surcharge_wrong_method', () => expect(methodSurchargeUsd('card', 20000)).toBe(580));
  });
});

describe('expired_payable', () => {
  it('mati: HOLD_EXPIRED; hidup: hold habis masih bisa dibayar lewat API', async () => {
    for (const bug of [false, true]) {
      await clean();
      const [d] = await directs(1);
      const g = guest();
      const bk = await book([d], g);
      const c = withAccess(g, bk.id);
      await fillPassengers(bk.id, c);
      await setOffset(16);
      const run = () => pay(bk.id, 'platform_balance', c);
      if (bug) expect((await on('expired_payable', run)).status).toBe('TICKETED');
      else expect(await code(run())).toBe('HOLD_EXPIRED');
    }
  });
});

describe('refund', () => {
  it('refund_no_seat: mati kursi kembali; hidup tidak', async () => {
    for (const bug of [false, true]) {
      await clean();
      const [d] = await directs(1);
      const { id, c } = await ticketed([d]);
      await requestRefund(id, 'x', c);
      const run = async () => decideRefund(id, await adminId(), { approve: true });
      await (bug ? on('refund_no_seat', run) : run());
      expect(await seats(d)).toBe(bug ? 149 : 150);
    }
  });

  it('refund_includes_surcharge: mati = total pesanan; hidup = total bayar', async () => {
    for (const bug of [false, true]) {
      await clean();
      const [d] = await directs(1);
      const { id, c } = await ticketed([d], 'card');
      const run = () => requestRefund(id, 'x', c);
      const r = await (bug ? on('refund_includes_surcharge', run) : run());
      if (bug) expect(r.refund!.amount.amount).toBe(r.payment!.amount.amount);
      else expect(r.refund!.amount.amount).toBe(r.price.total.amount);
    }
  });
});

describe('idor_booking', () => {
  it('mati: 404 untuk orang lain; hidup: terbuka; id tidak ada tetap 404', async () => {
    const [d] = await directs(1);
    const bk = await book([d], guest());
    expect(await code(getBooking(bk.id, guest()))).toBe('NOT_FOUND');
    await on('idor_booking', async () => {
      expect((await getBooking(bk.id, guest())).pnr).toBe(bk.pnr);
      expect(await code(getBooking('00000000-0000-4000-8000-000000000000', guest()))).toBe('NOT_FOUND');
    });
  });
});

describe('race_oversell', () => {
  it('mati: satu sukses; hidup: dua sukses untuk kursi terakhir', async () => {
    const [d] = await directs(1);
    const total = (await q1([d])).total;
    const mk = () => createBooking({ itineraries: [{ trip: 'outbound', flight_ids: [d] }], passengers: ONE, currency: 'USD', quoted_total: total }, guest());
    for (const bug of [false, true]) {
      await clean();
      await pool().query('UPDATE flights SET seats_left = 1 WHERE id = $1', [d]);
      const go = () => Promise.allSettled([mk(), mk()]);
      const r = await (bug ? on('race_oversell', go) : go());
      expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(bug ? 2 : 1);
      expect(await count('bookings')).toBe(bug ? 2 : 1);
    }
  });
});

describe('race_pending_limit', () => {
  it('mati: maksimal 3; hidup: melewati batas', async () => {
    const ds = await directs(4);
    const quotes = await Promise.all(ds.map((d) => q1([d])));
    for (const bug of [false, true]) {
      await clean();
      const g = guest();
      const go = () => Promise.allSettled(ds.map((d, i) => createBooking({ itineraries: [{ trip: 'outbound', flight_ids: [d] }], passengers: ONE, currency: 'USD', quoted_total: quotes[i].total }, g)));
      await (bug ? on('race_pending_limit', go) : go());
      expect(await count('bookings', "status = 'PENDING'")).toBe(bug ? 4 : 3);
    }
  });
});

describe('race_seat_double_release', () => {
  it('mati: kursi kembali sekali; hidup: pesanan A kembali dua kali', async () => {
    for (const bug of [false, true]) {
      await clean();
      const [d] = await directs(1);
      await ticketed([d]); // pemegang kursi lain: menjaga seats_left di bawah total agar pelanggaran tidak ditolak CHECK
      const g = guest();
      const a = await book([d], g);
      await book([d], guest());
      const future = new Date(Date.now() + 20 * 60_000);
      // Sapu mulai lebih dulu (membaca PENDING), batal A menyusul di tengah jendelanya.
      const go = () => Promise.allSettled([sweepHolds(future), new Promise((r) => setTimeout(r, 100)).then(() => cancelBooking(a.id, withAccess(g, a.id)))]);
      await (bug ? on('race_seat_double_release', go) : go());
      expect(await seats(d)).toBe(bug ? 150 : 149); // benar: hanya kursi tiket yang tersisa terjual
    }
  });
});

describe('chains dipakai', () => {
  it('sanity: data seed punya rantai transit', async () => {
    expect((await chains(1)).length).toBe(1);
  });
});
