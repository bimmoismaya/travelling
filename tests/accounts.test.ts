import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/lib/db';
import { POST as register } from '../src/app/api/v1/auth/register/route';
import { POST as login } from '../src/app/api/v1/auth/login/route';
import { POST as logout } from '../src/app/api/v1/auth/logout/route';
import { GET as me, PATCH as patchMe } from '../src/app/api/v1/me/route';
import { GET as meBookings } from '../src/app/api/v1/me/bookings/route';
import { POST as lookup } from '../src/app/api/v1/bookings/lookup/route';
import { GET as getBookingRoute } from '../src/app/api/v1/bookings/[id]/route';
import { pay } from '../src/lib/domain/bookings';
import { book, clean, contact, directs, ensureSeed, fillPassengers, guest, setOffset, withAccess } from './helpers';

const ctx = { params: Promise.resolve({}) };
const post = (url: string, data: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://x${url}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(data) });
const cookieOf = (res: Response, name: string) => res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(';')[0];

beforeAll(ensureSeed);
beforeEach(async () => {
  await clean();
  await pool().query('DELETE FROM users WHERE NOT is_seed');
});
afterAll(clean);

describe('auth', () => {
  it('daftar: 201 + cookie sesi; email sama beda huruf besar: EMAIL_TAKEN 409; validasi', async () => {
    const r = await register(post('/api/v1/auth/register', { email: 'Baru@Test.local', password: 'password1', name: 'Baru' }), ctx);
    expect(r.status).toBe(201);
    expect(cookieOf(r, 'session')).toBeTruthy();
    const dup = await register(post('/api/v1/auth/register', { email: 'baru@test.local', password: 'password1', name: 'X' }), ctx);
    expect(dup.status).toBe(409);
    expect((await dup.json()).code).toBe('EMAIL_TAKEN');
    expect((await register(post('/api/v1/auth/register', { email: 'a@b.co', password: 'pendek', name: 'X' }), ctx)).status).toBe(400);
  });

  it('login: sukses tidak peka huruf besar; gagal generik 401; logout hapus cookie', async () => {
    const ok = await login(post('/api/v1/auth/login', { email: 'USER@test.local', password: 'Test1234!' }), ctx);
    expect(ok.status).toBe(200);
    const bad = await login(post('/api/v1/auth/login', { email: 'user@test.local', password: 'salah' }), ctx);
    const none = await login(post('/api/v1/auth/login', { email: 'tidak@ada.local', password: 'salah' }), ctx);
    expect(bad.status).toBe(401);
    const [bj, nj] = [await bad.json(), await none.json()];
    expect(bj).toMatchObject({ code: 'UNAUTHENTICATED' });
    expect([nj.code, nj.message, none.status]).toEqual([bj.code, bj.message, 401]);
    const out = await logout(post('/api/v1/auth/logout', {}), ctx);
    expect(out.status).toBe(204);
    expect(out.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  it('login dibatasi 5/menit per IP: ke-6 RATE_LIMITED', async () => {
    const h = { 'x-forwarded-for': '10.9.9.9' };
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await login(post('/api/v1/auth/login', { email: 'user@test.local', password: 'salah' }, h), ctx)).status);
    expect(codes).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it('sesi 8 jam: 401 setelah jam dimajukan 8 jam (FR-A5)', async () => {
    const res = await login(post('/api/v1/auth/login', { email: 'user@test.local', password: 'Test1234!' }, { 'x-forwarded-for': '10.1.1.1' }), ctx);
    const h = { cookie: cookieOf(res, 'session')! };
    const get = () => me(new Request('http://x/api/v1/me', { headers: h }), ctx);
    expect((await get()).status).toBe(200);
    await setOffset(8 * 60 - 1);
    expect((await get()).status).toBe(200);
    await setOffset(8 * 60 + 1);
    expect((await get()).status).toBe(401);
  });
});

describe('/me', () => {
  it('GET tanpa login 401; PATCH sebagian; mata uang tidak dikenal 400', async () => {
    expect((await me(new Request('http://x'), ctx)).status).toBe(401);
    const reg = await register(post('/api/v1/auth/register', { email: 'm@test.local', password: 'password1', name: 'M' }), ctx);
    const h = { cookie: cookieOf(reg, 'session')!, 'content-type': 'application/json' };
    const patch = (b: unknown) => patchMe(new Request('http://x/api/v1/me', { method: 'PATCH', headers: h, body: JSON.stringify(b) }), ctx);
    expect(await (await patch({ locale: 'en', currency: 'EUR' })).json()).toMatchObject({ name: 'M', locale: 'en', currency: 'EUR' });
    expect((await patch({ currency: 'XXX' })).status).toBe(400);
    expect((await patch({ locale: 'fr' })).status).toBe(400);
  });

  it('/me/bookings: hanya milik sendiri, filter status, paginasi, tanpa field admin', async () => {
    const reg = await register(post('/api/v1/auth/register', { email: 'b@test.local', password: 'password1', name: 'B' }), ctx);
    const id = (await reg.json()).id as string;
    const [d1, d2, d3] = await directs(3);
    const mine = { userId: id, accessIds: [], guestId: null };
    const b1 = await book([d1], mine);
    await book([d2], mine);
    await book([d3], guest()); // milik guest lain
    await fillPassengers(b1.id, mine);
    await pay(b1.id, 'platform_balance', mine);
    const get = (qs = '') => meBookings(new Request(`http://x/api/v1/me/bookings${qs}`, { headers: { cookie: cookieOf(reg, 'session')! } }), ctx).then((r) => r.json());
    const all = await get();
    expect(all.total).toBe(2);
    expect(all.items[0]).not.toHaveProperty('contact_email');
    expect((await get('?status=TICKETED')).items.map((i: { id: string }) => i.id)).toEqual([b1.id]);
    expect((await get('?page_size=1&page=2')).items).toHaveLength(1);
  });
});

describe('akses guest (AC-12, AC-13)', () => {
  async function ticketedGuest() {
    const [d] = await directs(1);
    const g = guest();
    const bk = await book([d], g);
    await fillPassengers(bk.id, withAccess(g, bk.id));
    return bk;
  }

  it('lookup cocok: 200 + cookie booking_access yang membuka GET; salah PNR/email: 404 generik sama', async () => {
    const bk = await ticketedGuest();
    const good = await lookup(post('/api/v1/bookings/lookup', { pnr: bk.pnr.toLowerCase(), email: contact.email.toUpperCase() }, { 'x-forwarded-for': '10.2.2.2' }), ctx);
    expect(good.status).toBe(200);
    const access = cookieOf(good, 'booking_access')!;
    expect(access).toBeTruthy();
    const open = await getBookingRoute(new Request('http://x', { headers: { cookie: access } }), { params: Promise.resolve({ id: bk.id }) });
    expect(open.status).toBe(200);

    const h = { 'x-forwarded-for': '10.2.2.3' };
    const wrongEmail = await lookup(post('/api/v1/bookings/lookup', { pnr: bk.pnr, email: 'lain@example.com' }, h), ctx);
    const wrongPnr = await lookup(post('/api/v1/bookings/lookup', { pnr: 'ZZZZZZ', email: contact.email }, h), ctx);
    expect(wrongEmail.status).toBe(404);
    expect(wrongPnr.status).toBe(404);
    const a = await wrongEmail.json(), b = await wrongPnr.json();
    expect([a.code, a.message]).toEqual([b.code, b.message]);
  });

  it('pesanan orang lain tanpa cookie akses 404, bukan 403 (AC-12)', async () => {
    const bk = await ticketedGuest();
    const r = await getBookingRoute(new Request('http://x'), { params: Promise.resolve({ id: bk.id }) });
    expect(r.status).toBe(404);
    const reg = await register(post('/api/v1/auth/register', { email: 'o@test.local', password: 'password1', name: 'O' }), ctx);
    const r2 = await getBookingRoute(new Request('http://x', { headers: { cookie: cookieOf(reg, 'session')! } }), { params: Promise.resolve({ id: bk.id }) });
    expect(r2.status).toBe(404);
  });

  it('lookup dibatasi 10/menit per IP', async () => {
    const h = { 'x-forwarded-for': '10.3.3.3' };
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await lookup(post('/api/v1/bookings/lookup', { pnr: 'ZZZZZZ', email: 'a@b.co' }, h), ctx)).status);
    expect(codes.slice(0, 10).every((c) => c === 404)).toBe(true);
    expect(codes[10]).toBe(429);
  });

  it('cookie akses basi (epoch lama) diabaikan', async () => {
    const bk = await ticketedGuest();
    const good = await lookup(post('/api/v1/bookings/lookup', { pnr: bk.pnr, email: contact.email }, { 'x-forwarded-for': '10.4.4.4' }), ctx);
    const access = cookieOf(good, 'booking_access')!;
    await pool().query('UPDATE qa_settings SET session_epoch = session_epoch + 1');
    const r = await getBookingRoute(new Request('http://x', { headers: { cookie: access } }), { params: Promise.resolve({ id: bk.id }) });
    expect(r.status).toBe(404);
  });
});
