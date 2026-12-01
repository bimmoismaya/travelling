import { AppError, withApi } from '@/lib/errors';
import { body, clientIp, json } from '@/lib/http';
import { lookupSchema } from '@/lib/schemas';
import { lookup } from '@/lib/domain/accounts';
import { ctxOf, ensureGuest, grantAccess } from '@/lib/access';
import { LIMITS, rateLimited } from '@/lib/rate-limit';

export const POST = withApi(async (req) => {
  if (rateLimited(`lookup:${clientIp(req)}`, LIMITS.lookup)) throw new AppError('RATE_LIMITED', 'Terlalu banyak permintaan');
  const h = await ctxOf(req);
  const i = await body(req, lookupSchema);
  ensureGuest(h);
  const r = await lookup(i.pnr, i.email, h.ctx);
  await grantAccess(h, r.id, true);
  return json(r.view, 200, h.setCookies);
});
