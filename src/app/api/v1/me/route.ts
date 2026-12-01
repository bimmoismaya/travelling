import { withApi } from '@/lib/errors';
import { body, json } from '@/lib/http';
import { patchMeSchema } from '@/lib/schemas';
import { getUser, updateUser } from '@/lib/domain/accounts';
import { getSession, prefCookies } from '@/lib/auth';

export const GET = withApi(async (req) => json(await getUser((await getSession(req, true)).session!.userId)));

export const PATCH = withApi(async (req) => {
  const { session } = await getSession(req, true);
  const u = await updateUser(session!.userId, await body(req, patchMeSchema));
  return json(u, 200, prefCookies(u));
});
