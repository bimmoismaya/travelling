import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generate, localToUtc } from '../db/seed/generate';
import { seedReference } from '../db/seed';
import { loadEnv, seedEnv } from '../src/lib/env';
import { isBugActive, activeBugCount } from '../src/lib/bugs';
import { pool, tx } from '../src/lib/db';
import { now } from '../src/lib/clock';
import { advisoryLock } from '../src/lib/lock';
import { getSession, signSession, SESSION_COOKIE } from '../src/lib/auth';
import { AppError, ERROR_STATUS } from '../src/lib/errors';
import { rateLimited } from '../src/lib/rate-limit';

const BASE = '2026-01-01';
const req = (token: string) => new Request('http://x', { headers: { cookie: `${SESSION_COOKIE}=${token}` } });

describe('env', () => {
  const ok = { DATABASE_URL: 'x', JWT_SECRET: 'a'.repeat(32) };
  it('seed menolak SEED_BASE_DATE kosong atau salah format', () => {
    expect(() => seedEnv(ok)).toThrow();
    expect(() => seedEnv({ ...ok, SEED_BASE_DATE: '01-01-2026' })).toThrow();
    expect(() => seedEnv({ ...ok, SEED_BASE_DATE: '2026-13-45' })).toThrow();
    expect(seedEnv({ ...ok, SEED_BASE_DATE: BASE }).SEED_BASE_DATE).toBe(BASE);
  });
  it('JWT_SECRET pendek ditolak', () => {
    expect(() => loadEnv({ DATABASE_URL: 'x', JWT_SECRET: 'pendek' })).toThrow();
  });
});

describe('bugs', () => {
  it('default kosong', () => {
    expect(isBugActive('double_pay')).toBe(false);
    expect(activeBugCount()).toBe(0);
  });
});

describe('seed deterministik', () => {
  it('generate dua kali identik, ~54.000 penerbangan, 3 kabin', () => {
    const a = generate(42, BASE), b = generate(42, BASE);
    expect(a).toEqual(b);
    expect(a.flights.length).toBeGreaterThan(50000);
    expect(a.flights.length % 3).toBe(0);
    expect(a.airports.filter((x) => x.is_hub).length).toBeGreaterThanOrEqual(26);
  });
  it('seed berbeda menghasilkan data berbeda', () => {
    expect(generate(43, BASE).flights[5].depart_at).not.toBe(generate(42, BASE).flights[5].depart_at);
  });
  it('jam lokal dikonversi ke UTC sesuai zona (Jakarta +7, DST New York)', () => {
    const d = Date.UTC(2026, 0, 1);
    expect(new Date(localToUtc(d, 600, 'Asia/Jakarta')).toISOString()).toBe('2026-01-01T03:00:00.000Z');
    expect(new Date(localToUtc(Date.UTC(2026, 6, 1), 600, 'America/New_York')).toISOString()).toBe('2026-07-01T14:00:00.000Z');
  });
});

describe('database', () => {
  const digest = async () => {
    const r = await pool().query(`SELECT md5(string_agg(f::text, '' ORDER BY f.id)) AS h FROM flights f`);
    return r.rows[0].h as string;
  };
  beforeAll(async () => {
    await tx((c) => seedReference(c, 42, BASE));
  });
  afterAll(async () => {
    await pool().query('UPDATE qa_settings SET time_offset_minutes = 0, session_epoch = 1 WHERE id = 1');
  });

  it('12 tabel domain ada', async () => {
    const r = await pool().query(
      `SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema='public' AND table_name <> 'schema_migrations'`,
    );
    expect(r.rows[0].n).toBe(12);
  });
  it('seed dua kali menghasilkan data identik (kecuali created_at)', async () => {
    const q = `SELECT md5(string_agg(concat_ws('|', id, airline_id, flight_no, origin_id, destination_id, depart_at, arrive_at, cabin, base_price, baggage_kg, seats_total, seats_left), ',' ORDER BY id)) AS h FROM flights`;
    const h1 = (await pool().query(q)).rows[0].h;
    await tx((c) => seedReference(c, 42, BASE));
    expect((await pool().query(q)).rows[0].h).toBe(h1);
    expect(await digest()).toBeTruthy();
  });
  it('akun uji, kurs, seed_base_date', async () => {
    const u = await pool().query('SELECT email, role, is_seed FROM users ORDER BY email');
    expect(u.rows).toEqual([
      { email: 'admin@test.local', role: 'admin', is_seed: true },
      { email: 'user@test.local', role: 'user', is_seed: true },
    ]);
    expect((await pool().query('SELECT count(*)::int n FROM fx_rates')).rows[0].n).toBe(8);
    expect((await pool().query(`SELECT to_char(seed_base_date,'YYYY-MM-DD') d FROM qa_settings`)).rows[0].d).toBe(BASE);
  });

  it('clock.now memakai time_offset_minutes', async () => {
    await pool().query('UPDATE qa_settings SET time_offset_minutes = 120 WHERE id = 1');
    const diff = (await now()).getTime() - Date.now();
    await pool().query('UPDATE qa_settings SET time_offset_minutes = 0 WHERE id = 1');
    expect(diff).toBeGreaterThan(119 * 60_000);
    expect(diff).toBeLessThan(121 * 60_000);
  });

  it('lockKey: kunci advisory yang sama saling menunggu, lock_timeout berlaku', async () => {
    const a = await pool().connect(), b = await pool().connect();
    try {
      await a.query('BEGIN');
      await advisoryLock(a, 'owner', 'user:1');
      await b.query('BEGIN');
      const got = (await b.query(`SELECT pg_try_advisory_xact_lock(hashtextextended('owner:user:1', 0)) AS g`)).rows[0].g;
      expect(got).toBe(false); // rumus sama = kunci sama
    } finally {
      await a.query('ROLLBACK');
      await b.query('ROLLBACK');
      a.release();
      b.release();
    }
  });

  it('tx mengulang transaksi saat deadlock (40P01)', async () => {
    let n = 0;
    const out = await tx(async () => {
      if (++n < 3) throw Object.assign(new Error('dl'), { code: '40P01' });
      return 'ok';
    });
    expect([out, n]).toEqual(['ok', 3]);
  });

  describe('sesi', () => {
    const uid = '00000000-0000-4000-8000-000000000001';
    it('valid, lalu kedaluwarsa setelah jam dimajukan > 8 jam', async () => {
      const t = await signSession({ userId: uid, role: 'user' });
      expect((await getSession(req(t))).session?.userId).toBe(uid);
      await pool().query('UPDATE qa_settings SET time_offset_minutes = 9*60 WHERE id = 1');
      expect(await getSession(req(t))).toEqual({ session: null, clear: true });
      await expect(getSession(req(t), true)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
      await pool().query('UPDATE qa_settings SET time_offset_minutes = 0 WHERE id = 1');
    });
    it('epoch lama: publik dianggap tidak ada, wajib login 401', async () => {
      const t = await signSession({ userId: uid, role: 'user' });
      await pool().query('UPDATE qa_settings SET session_epoch = session_epoch + 1 WHERE id = 1');
      expect(await getSession(req(t))).toEqual({ session: null, clear: true });
      await expect(getSession(req(t), true)).rejects.toBeInstanceOf(AppError);
    });
    it('tanpa cookie: publik null tanpa hapus, wajib login 401', async () => {
      expect(await getSession(new Request('http://x'))).toEqual({ session: null, clear: false });
      await expect(getSession(new Request('http://x'), true)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    });
  });
});

describe('util', () => {
  it('tabel kode error mengikuti PRD 14.6', () => {
    expect(ERROR_STATUS).toMatchObject({ VALIDATION_FAILED: 400, SOLD_OUT: 409, HOLD_EXPIRED: 410, RATE_LIMITED: 429 });
    expect(Object.keys(ERROR_STATUS)).toHaveLength(14);
  });
  it('pembatas laju: blokir setelah batas', () => {
    const k = 'test:' + Math.random();
    expect([1, 2, 3].map(() => rateLimited(k, 2))).toEqual([false, false, true]);
  });
});


describe('qa guard dan format error', () => {
  it('requireQaMode: 404 bila QA_MODE mati', async () => {
    const { requireQaMode } = await import('../src/lib/errors');
    const prev = process.env.QA_MODE;
    process.env.QA_MODE = 'false';
    expect(() => requireQaMode()).toThrowError(expect.objectContaining({ code: 'NOT_FOUND' }));
    process.env.QA_MODE = 'true';
    expect(() => requireQaMode()).not.toThrow();
    process.env.QA_MODE = prev;
  });
  it('withApi: { code, message, details, request_id } dan status dari tabel', async () => {
    const { withApi } = await import('../src/lib/errors');
    const res = await withApi(async () => {
      throw new AppError('SOLD_OUT', 'habis');
    })(new Request('http://x'), { params: Promise.resolve({}) });
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(Object.keys(body).sort()).toEqual(['code', 'details', 'message', 'request_id']);
    expect(body.request_id).toBe(res.headers.get('x-request-id'));
  });
});

describe('openapi', () => {
  it('memuat semua endpoint PRD 14.4', async () => {
    const { parse } = await import('yaml');
    const { readFileSync } = await import('node:fs');
    const paths = Object.keys(parse(readFileSync('openapi.yaml', 'utf8')).paths);
    for (const p of ['/flights/quote', '/bookings/{id}/payment-options', '/bookings/{id}/ticket', '/bookings/lookup', '/auth/login', '/me/bookings',
      '/admin/bookings/{id}/refund/approve', '/qa/time/advance', '/qa/bugs', '/health']) expect(paths).toContain(p);
    expect(paths).toHaveLength(27);
  });
});
