import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/lib/db';
import { signSession, getSession, SESSION_COOKIE } from '../src/lib/auth';
import { advanceTime, getChaos, reset, requireQaAdmin, setChaos, seed } from '../src/lib/qa';
import { GET as bugs } from '../src/app/api/v1/qa/bugs/route';
import { createBooking, quote } from '../src/lib/domain/bookings';
import { clean, directs, ensureSeed, guest, today } from './helpers';

const ctx = { params: Promise.resolve({}) };
const adminReq = async () => {
  const id = (await pool().query("SELECT id FROM users WHERE email = 'admin@test.local'")).rows[0].id;
  return new Request('http://x/api/v1/qa/bugs', { headers: { cookie: `${SESSION_COOKIE}=${await signSession({ userId: id, role: 'admin' })}` } });
};

beforeAll(ensureSeed);
afterEach(async () => {
  process.env.QA_MODE = 'false';
  await setChaos({ latency_ms: 0, error_rate: 0, price_drift_pct: 0 });
  await clean();
});

describe('qa', () => {
  it('QA_MODE=false: /qa/* 404 walau admin', async () => {
    process.env.QA_MODE = 'false';
    const res = await bugs(await adminReq(), ctx);
    expect(res.status).toBe(404);
  });

  it('QA_MODE=true: admin 200 hanya active_count; tanpa sesi 401', async () => {
    process.env.QA_MODE = 'true';
    const res = await bugs(await adminReq(), ctx);
    expect(await res.json()).toEqual({ active_count: 0 });
    await expect(requireQaAdmin(new Request('http://x'))).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('reset: sesi lama gugur, offset 0, chaos utuh, user non-seed hilang', async () => {
    const req = await adminReq();
    await setChaos({ latency_ms: 5, error_rate: 0.25, price_drift_pct: 3 });
    await advanceTime(30);
    await pool().query("INSERT INTO users (email, password_hash, name) VALUES ('x@y.z', 'h', 'X')");
    const t0 = Date.now();
    await reset();
    expect(Date.now() - t0).toBeLessThan(30_000);
    expect((await getSession(req)).session).toBeNull();
    expect(await getChaos()).toEqual({ latency_ms: 5, error_rate: 0.25, price_drift_pct: 3 });
    expect((await pool().query('SELECT time_offset_minutes AS m FROM qa_settings')).rows[0].m).toBe(0);
    expect((await pool().query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(2);
  });

  it('drift: satu kali PRICE_CHANGED, lalu total baru diterima', async () => {
    process.env.QA_MODE = 'true';
    await setChaos({ price_drift_pct: 10 });
    const input = { itineraries: [{ trip: 'outbound' as const, flight_ids: await directs(1) }], passengers: { adult: 1, child: 0, infant: 0 }, currency: 'USD' };
    const q = (await quote(input)).total;
    const g = guest();
    const err = await createBooking({ ...input, quoted_total: q }, g).catch((e) => e);
    expect(err.code).toBe('PRICE_CHANGED');
    expect(err.details.new_total.amount).toBe(Math.round(q.amount * 1.1));
    const b = await createBooking({ ...input, quoted_total: err.details.new_total }, g);
    expect((await pool().query('SELECT total_amount FROM bookings WHERE id = $1', [b.id])).rows[0].total_amount).toBe(err.details.new_total.amount);
  });

  it('time/advance menambah offset', async () => {
    await advanceTime(10);
    expect((await advanceTime(5)).time_offset_minutes).toBe(15);
  });

  it('seed ulang < 120 dtk dan menyimpan seed_base_date', async () => {
    process.env.SEED_BASE_DATE = today();
    const t0 = Date.now();
    const r = await seed();
    expect(Date.now() - t0).toBeLessThan(120_000);
    expect(r.seed_base_date).toBe(today());
  }, 130_000);
});
