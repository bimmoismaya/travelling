import { withApi } from '@/lib/errors';
import { body, json } from '@/lib/http';
import { quoteSchema } from '@/lib/schemas';
import { quote } from '@/lib/domain/bookings';
import { ctxOf } from '@/lib/access';

export const POST = withApi(async (req) => {
  const { setCookies } = await ctxOf(req);
  return json(await quote(await body(req, quoteSchema)), 200, setCookies);
});
