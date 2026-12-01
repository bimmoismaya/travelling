import { AppError, withApi } from '@/lib/errors';
import { body, clientIp, json } from '@/lib/http';
import { loginSchema } from '@/lib/schemas';
import { login } from '@/lib/domain/accounts';
import { prefCookies, sessionCookie, signSession } from '@/lib/auth';
import { LIMITS, rateLimited } from '@/lib/rate-limit';

export const POST = withApi(async (req) => {
  if (rateLimited(`login:${clientIp(req)}`, LIMITS.login)) throw new AppError('RATE_LIMITED', 'Terlalu banyak percobaan');
  const i = await body(req, loginSchema);
  const u = await login(i.email, i.password);
  return json(u, 200, [sessionCookie(await signSession({ userId: u.id, role: u.role })), ...prefCookies(u)]);
});
