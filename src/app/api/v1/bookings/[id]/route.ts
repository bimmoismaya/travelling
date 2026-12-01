import { withApi } from '@/lib/errors';
import { idParam, json } from '@/lib/http';
import { getBooking } from '@/lib/domain/bookings';
import { ctxOf } from '@/lib/access';

export const GET = withApi(async (req, { params }) => {
  const h = await ctxOf(req);
  return json(await getBooking(idParam((await params).id), h.ctx), 200, h.setCookies);
});
