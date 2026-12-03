import argon2 from 'argon2';
import { SignJWT, jwtVerify } from 'jose';
import { AppError } from './errors';
import { now } from './clock';
import { pool } from './db';
import { loadEnv } from './env';

export const SESSION_COOKIE = 'session';
const SESSION_SECONDS = 8 * 3600;
const key = () => new TextEncoder().encode(loadEnv().JWT_SECRET);

export const hashPassword = (p: string) => argon2.hash(p);
export const verifyPassword = (hash: string, p: string) => argon2.verify(hash, p);

export type Session = { userId: string; role: 'user' | 'admin' };

async function epoch(): Promise<number> {
  const r = await pool().query<{ e: number }>('SELECT session_epoch AS e FROM qa_settings WHERE id = 1');
  return r.rows[0].e;
}

export async function signSession(s: Session): Promise<string> {
  const iat = Math.floor((await now()).getTime() / 1000);
  return new SignJWT({ role: s.role, session_epoch: await epoch() })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(s.userId)
    .setIssuedAt(iat)
    .setExpirationTime(iat + SESSION_SECONDS)
    .sign(key());
}

export function sessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_SECONDS}`;
}
export const clearSessionCookie = `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;

function readCookie(req: Request, name: string): string | null {
  const m = (req.headers.get('cookie') ?? '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : null;
}

/**
 * Verifikasi `exp` memakai clock.now(). Cookie berepoch lama atau kedaluwarsa:
 * endpoint publik (required=false) menganggapnya tidak ada dan `clear` bernilai true agar dihapus;
 * endpoint yang butuh login (required=true) menjawab 401.
 */
export async function getSession(req: Request, required = false): Promise<{ session: Session | null; clear: boolean }> {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) {
    if (required) throw new AppError('UNAUTHENTICATED', 'Perlu login');
    return { session: null, clear: false };
  }
  try {
    const { payload } = await jwtVerify(token, key(), { currentDate: await now() });
    if (payload.session_epoch !== (await epoch())) throw new Error('stale');
    return { session: { userId: payload.sub as string, role: payload.role as Session['role'] }, clear: false };
  } catch {
    if (required) throw new AppError('UNAUTHENTICATED', 'Sesi tidak valid atau habis');
    return { session: null, clear: true };
  }
}

/** Endpoint /admin/*: 401 belum login, 403 bukan admin. */
export async function requireAdmin(req: Request): Promise<Session> {
  const { session } = await getSession(req, true);
  if (session!.role !== 'admin') throw new AppError('FORBIDDEN', 'Hanya admin');
  return session!;
}

/** Bahasa dan mata uang profil menjadi cookie tampilan (FR-C1). Cookie ini bukan rahasia. */
export function prefCookies(u: { locale: string; currency: string }): string[] {
  const a = 'Path=/; SameSite=Lax; Max-Age=31536000';
  return [`locale=${u.locale}; ${a}`, `currency=${u.currency}; ${a}`];
}
