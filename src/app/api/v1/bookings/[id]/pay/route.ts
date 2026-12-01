import { withApi } from '@/lib/errors';
import { body, idParam, json } from '@/lib/http';
import { paySchema } from '@/lib/schemas';
import { pay } from '@/lib/domain/bookings';
import type { Method } from '@/lib/domain/pricing';
import { ctxOf } from '@/lib/access';

export const POST = withApi(async (req, { params }) => {
  const h = await ctxOf(req);
  const { method } = await body(req, paySchema);
  return json(await pay(idParam((await params).id), method as Method, h.ctx), 200, h.setCookies);
});
