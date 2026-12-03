import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/lib/db';
import { adminList, decideRefund, pay, requestRefund } from '../src/lib/domain/bookings';
import { refundTerms } from '../src/lib/domain/refund';
import { requireAdmin, signSession } from '../src/lib/auth';
import { book, chains, clean, directs, ensureSeed, fillPassengers, guest, seats, setOffset, withAccess } from './helpers';

beforeAll(ensureSeed);
beforeEach(clean);
afterAll(clean);

const adminId = async () => (await pool().query("SELECT id FROM users WHERE email = 'admin@test.local'")).rows[0].id as string;

async function ticketed(ids: string[], method: 'card' | 'platform_balance' = 'platform_balance') {
  const ctx = guest();
  const bk = await book(ids, ctx);
  const c = withAccess(ctx, bk.id);
  await fillPassengers(bk.id, c);
  await pay(bk.id, method, c);
  return { id: bk.id, c };
}
const departMs = async (id: string) => Date.parse((await pool().query('SELECT flight_snapshot FROM booking_segments WHERE booking_id = $1 ORDER BY position LIMIT 1', [id])).rows[0].flight_snapshot.depart_at);
const nowMs = async () => Date.now() + (await pool().query('SELECT time_offset_minutes m FROM qa_settings')).rows[0].m * 60000;

describe('refundTerms', () => {
  const dep = new Date('2026-12-10T00:00:00Z');
  it('>24 jam 100%, tepat 24 jam 50%, setelah berangkat ditolak', () => {
    expect(refundTerms(dep, 1001, new Date('2026-12-08T23:59:59Z')).percent).toBe(100);
    expect(refundTerms(dep, 1001, new Date('2026-12-09T00:00:00Z')).percent).toBe(50);
    expect(() => refundTerms(dep, 1001, dep)).toThrowError(expect.objectContaining({ code: 'REFUND_NOT_ALLOWED' }));
  });
  it('50% dibulatkan setengah ke atas', () => {
    expect(refundTerms(dep, 1001, new Date('2026-12-09T12:00:00Z')).amount).toBe(501);
    expect(refundTerms(dep, 1000, new Date('2026-12-09T12:00:00Z')).amount).toBe(500);
  });
});

describe('refund (AC-10, AC-11, AC-20)', () => {
  it('100% tanpa biaya metode; setuju: REFUNDED, kursi kembali sekali, payment refunded, audit', async () => {
    const [f1, f2] = (await chains(1))[0];
    const { id, c } = await ticketed([f1, f2], 'card');
    expect(await seats(f1)).toBe(149);
    const r = await requestRefund(id, 'batal', c);
    expect(r.status).toBe('REFUND_REQUESTED');
    expect(r.refund!.percent).toBe(100);
    expect(r.refund!.amount).toEqual(r.price.total);
    expect(r.payment!.surcharge_amount.amount).toBeGreaterThan(0);

    const a = await decideRefund(id, await adminId(), { approve: true });
    expect(a.status).toBe('REFUNDED');
    expect(a.payment!.status).toBe('refunded');
    expect(a.payment!.refund_amount).toEqual(r.refund!.amount);
    expect(await seats(f1)).toBe(150);
    expect(await seats(f2)).toBe(150);
    await expect(decideRefund(id, await adminId(), { approve: true })).rejects.toMatchObject({ code: 'INVALID_STATE' });
    expect(await seats(f1)).toBe(150);
    expect((await pool().query("SELECT action FROM audit_logs WHERE entity_id = $1", [id])).rows).toEqual([{ action: 'refund.approve' }]);
    expect((await pool().query("SELECT actor_type FROM booking_status_history WHERE booking_id = $1 AND to_status = 'REFUNDED'", [id])).rows[0].actor_type).toBe('admin');
  });

  it('<=24 jam: 50%', async () => {
    const [d] = await directs(1);
    const { id, c } = await ticketed([d]);
    await setOffset(Math.ceil(((await departMs(id)) - (await nowMs())) / 60000) - 60);
    const r = await requestRefund(id, 'x', c);
    expect(r.refund!.percent).toBe(50);
    expect(r.refund!.amount.amount).toBe(Math.floor((r.price.total.amount * 50 + 50) / 100));
  });

  it('setelah berangkat: REFUND_NOT_ALLOWED, status tetap TICKETED', async () => {
    const [d] = await directs(1);
    const { id, c } = await ticketed([d]);
    await setOffset(Math.ceil(((await departMs(id)) - (await nowMs())) / 60000) + 5);
    await expect(requestRefund(id, 'x', c)).rejects.toMatchObject({ code: 'REFUND_NOT_ALLOWED' });
    expect((await pool().query('SELECT status FROM bookings WHERE id = $1', [id])).rows[0].status).toBe('TICKETED');
  });

  it('tolak: kembali TICKETED, kolom refund kosong kecuali alasan tolak, alasan di riwayat dan audit, kursi tetap tertahan', async () => {
    const [d] = await directs(1);
    const { id, c } = await ticketed([d]);
    await requestRefund(id, 'x', c);
    const r = await decideRefund(id, await adminId(), { approve: false, reason: 'sudah dipakai' });
    expect(r.status).toBe('TICKETED');
    expect(r.refund).toBeNull();
    expect(r.refund_decision_reason).toBe('sudah dipakai'); // pembeli melihat alasan tolak
    expect(r.payment!.refund_amount).toBeNull();
    expect((await requestRefund(id, 'coba lagi', c)).refund_decision_reason).toBeNull(); // pengajuan baru menghapusnya
    expect(await seats(d)).toBe(149);
    expect((await pool().query('SELECT reason FROM booking_status_history WHERE booking_id = $1 AND to_status = $2', [id, 'TICKETED'])).rows.map((x) => x.reason)).toContain('sudah dipakai');
    expect((await pool().query('SELECT diff FROM audit_logs WHERE entity_id = $1', [id])).rows[0].diff.reason).toBe('sudah dipakai');
  });

  it('bukan TICKETED: INVALID_STATE; pesanan orang lain 404', async () => {
    const [d] = await directs(1);
    const ctx = guest();
    const bk = await book([d], ctx);
    await expect(requestRefund(bk.id, 'x', withAccess(ctx, bk.id))).rejects.toMatchObject({ code: 'INVALID_STATE' });
    await expect(requestRefund(bk.id, 'x', guest())).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('FR-X5: keputusan refund serentak', () => {
  it('setuju vs tolak, setuju vs setuju: satu menang, kursi konsisten', async () => {
    for (const second of [{ approve: false as const, reason: 'x' }, { approve: true as const }]) {
      await clean();
      const [d] = await directs(1);
      const { id, c } = await ticketed([d]);
      await requestRefund(id, 'x', c);
      const a = await adminId();
      const r = await Promise.allSettled([decideRefund(id, a, { approve: true }), decideRefund(id, a, second)]);
      expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      expect((r.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason.code).toBe('INVALID_STATE');
      const st = (await pool().query('SELECT status FROM bookings WHERE id = $1', [id])).rows[0].status;
      expect(await seats(d)).toBe(st === 'REFUNDED' ? 150 : 149);
    }
  });
});

describe('admin', () => {
  it('daftar: filter status, cari PNR/email, paginasi, terbaru dulu', async () => {
    const [a, b] = await directs(2);
    const x = await ticketed([a]);
    const y = await ticketed([b]);
    const all = await adminList({ page: 1, page_size: 20 });
    expect(all.total).toBe(2);
    expect(all.items[0].id).toBe(y.id);
    expect(all.items[0].route).toMatch(/^[A-Z]{3}-[A-Z]{3}$/);
    expect((await adminList({ page: 1, page_size: 1 })).items).toHaveLength(1);
    expect((await adminList({ status: 'REFUNDED', page: 1, page_size: 20 })).total).toBe(0);
    const pnr = (await pool().query('SELECT pnr FROM bookings WHERE id = $1', [x.id])).rows[0].pnr;
    expect((await adminList({ q: pnr.toLowerCase(), page: 1, page_size: 20 })).items.map((i) => i.id)).toEqual([x.id]);
    expect((await adminList({ q: 'tester@example', page: 1, page_size: 20 })).total).toBe(2);
    expect((await adminList({ q: '%', page: 1, page_size: 20 })).total).toBe(0);
  });

  it('non-admin 403, tanpa sesi 401 (AC-12)', async () => {
    const uid = (await pool().query("SELECT id FROM users WHERE email = 'user@test.local'")).rows[0].id;
    const req = new Request('http://x', { headers: { cookie: `session=${await signSession({ userId: uid, role: 'user' })}` } });
    await expect(requireAdmin(req)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(requireAdmin(new Request('http://x'))).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });
});
