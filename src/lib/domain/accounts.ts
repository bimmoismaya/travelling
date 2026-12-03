import { AppError } from '../errors';
import { pool } from '../db';
import { hashPassword, verifyPassword } from '../auth';
import { getBooking, type Ctx } from './bookings';

const COLS = 'id, email, name, role, locale, currency';
type User = { id: string; email: string; name: string; role: 'user' | 'admin'; locale: string; currency: string };

export async function register(i: { email: string; password: string; name: string }): Promise<User> {
  try {
    const r = await pool().query(
      `INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3) RETURNING ${COLS}`,
      [i.email, await hashPassword(i.password), i.name],
    );
    return r.rows[0];
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new AppError('EMAIL_TAKEN', 'Email sudah terdaftar');
    throw e;
  }
}

// Hash tiruan agar waktu respons login tidak membedakan email yang ada dari yang tidak.
const dummy = hashPassword('tidak-dipakai');

export async function login(email: string, password: string): Promise<User> {
  const row = (await pool().query(`SELECT ${COLS}, password_hash FROM users WHERE lower(email) = lower($1)`, [email])).rows[0];
  const ok = await verifyPassword(row?.password_hash ?? (await dummy), password).catch(() => false);
  if (!row || !ok) throw new AppError('UNAUTHENTICATED', 'Email atau password salah');
  const { password_hash: _h, ...user } = row;
  return user;
}

export async function getUser(id: string): Promise<User> {
  const u = (await pool().query(`SELECT ${COLS} FROM users WHERE id = $1`, [id])).rows[0];
  if (!u) throw new AppError('UNAUTHENTICATED', 'Sesi tidak valid');
  return u;
}

export async function updateUser(id: string, p: { name?: string; locale?: string; currency?: string }): Promise<User> {
  if (p.currency && !(await pool().query('SELECT 1 FROM fx_rates WHERE quote = $1', [p.currency])).rowCount)
    throw new AppError('VALIDATION_FAILED', 'invalid_currency', { field: 'currency', reason: 'invalid_currency' });
  await pool().query(
    'UPDATE users SET name = coalesce($2, name), locale = coalesce($3, locale), currency = coalesce($4, currency), updated_at = now() WHERE id = $1',
    [id, p.name ?? null, p.locale ?? null, p.currency ?? null],
  );
  return getUser(id);
}

/** Cocok PNR + email kontak (tanpa peka huruf besar/kecil). Salah apa pun: 404 generik, satu kueri. */
export async function lookup(pnr: string, email: string, ctx: Ctx) {
  const row = (await pool().query(
    'SELECT id FROM bookings WHERE pnr = upper($1) AND lower(contact_email) = lower($2)', [pnr, email],
  )).rows[0];
  if (!row) throw new AppError('NOT_FOUND', 'Pesanan tidak ditemukan');
  const view = await getBooking(row.id, { ...ctx, accessIds: [...ctx.accessIds, row.id] });
  return { id: row.id as string, view };
}
