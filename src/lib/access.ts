import { SignJWT, jwtVerify } from 'jose';
import { randomUUID } from 'node:crypto';
import { getSession, clearSessionCookie } from './auth';
import { now } from './clock';
import { pool } from './db';
import { loadEnv } from './env';
import type { Ctx } from './domain/bookings';

const ACCESS = 'booking_access';
const GUEST = 'guest_id';
const WEEK = 7 * 86400;
const key = () => new TextEncoder().encode(loadEnv().JWT_SECRET);
const attrs = (maxAge: number) => `HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`;

function cookie(req: Request, name: string): string | null {
  const m = (req.headers.get('cookie') ?? '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : null;
}

async function epoch(): Promise<number> {
  return (await pool().query('SELECT session_epoch AS e FROM qa_settings WHERE id = 1')).rows[0].e;
}

async function readAccess(req: Request): Promise<{ ids: string[]; clear: boolean }> {
  const t = cookie(req, ACCESS);
  if (!t) return { ids: [], clear: false };
  try {
    const { payload } = await jwtVerify(t, key(), { currentDate: await now() });
    if (payload.session_epoch !== (await epoch())) throw new Error('stale');
    return { ids: payload.ids as string[], clear: false };
  } catch {
    return { ids: [], clear: true }; // basi atau rusak: dianggap tidak ada dan dihapus
  }
}

export type HttpCtx = { ctx: Ctx; setCookies: string[] };

/** Membangun konteks pemanggil dari cookie. Cookie basi dihapus lewat Set-Cookie (endpoint publik). */
export async function ctxOf(req: Request, requireLogin = false): Promise<HttpCtx> {
  const setCookies: string[] = [];
  const { session, clear } = await getSession(req, requireLogin);
  if (clear) setCookies.push(clearSessionCookie);
  const access = await readAccess(req);
  if (access.clear) setCookies.push(`${ACCESS}=; ${attrs(0)}`);
  const g = cookie(req, GUEST);
  return {
    ctx: { userId: session?.userId ?? null, accessIds: access.ids, guestId: g && /^[0-9a-f-]{36}$/i.test(g) ? g : null },
    setCookies,
  };
}

/** Guest mendapat guest_id (bila belum ada) dan id pesanan baru di booking_access (maks 20). */
export async function grantAccess(h: HttpCtx, bookingId: string, force = false): Promise<void> {
  if (h.ctx.userId && !force) return; // pemilik akun tidak butuh cookie; lookup memaksa karena pesanan bukan miliknya
  const ids = [...h.ctx.accessIds, bookingId].slice(-20);
  const iat = Math.floor((await now()).getTime() / 1000);
  const token = await new SignJWT({ ids, session_epoch: await epoch() })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt(iat).setExpirationTime(iat + WEEK).sign(key());
  h.setCookies.push(`${ACCESS}=${token}; ${attrs(WEEK)}`);
  if (!h.ctx.userId && !h.ctx.guestId) h.setCookies.push(`${GUEST}=${h.ctx.guestId = randomUUID()}; ${attrs(365 * 86400)}`);
}

/** Guest belum punya guest_id: terbitkan sebelum membuat pesanan. */
export function ensureGuest(h: HttpCtx): void {
  if (!h.ctx.userId && !h.ctx.guestId) h.setCookies.push(`${GUEST}=${(h.ctx.guestId = randomUUID())}; ${attrs(365 * 86400)}`);
}
