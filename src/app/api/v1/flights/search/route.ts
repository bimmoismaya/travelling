import { AppError, withApi } from '@/lib/errors';
import { body, json } from '@/lib/http';
import { searchSchema } from '@/lib/schemas';
import { searchFlights } from '@/lib/domain/search';
import { ctxOf } from '@/lib/access';
import { LIMITS, rateLimited } from '@/lib/rate-limit';

export const POST = withApi(async (req) => {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0].trim() ?? 'local';
  if (rateLimited(`search:${ip}`, LIMITS.search)) throw new AppError('RATE_LIMITED', 'Terlalu banyak permintaan');
  const { setCookies } = await ctxOf(req);
  return json(await searchFlights(await body(req, searchSchema)), 200, setCookies);
});
