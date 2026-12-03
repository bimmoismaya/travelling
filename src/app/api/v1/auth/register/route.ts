import { withApi } from '@/lib/errors';
import { body, json } from '@/lib/http';
import { registerSchema } from '@/lib/schemas';
import { register } from '@/lib/domain/accounts';
import { prefCookies, sessionCookie, signSession } from '@/lib/auth';

export const POST = withApi(async (req) => {
  const u = await register(await body(req, registerSchema));
  return json(u, 201, [sessionCookie(await signSession({ userId: u.id, role: u.role })), ...prefCookies(u)]);
});
