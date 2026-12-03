import { withApi } from '@/lib/errors';
import { idParam, json } from '@/lib/http';
import { cancelBooking } from '@/lib/domain/bookings';
import { ctxOf } from '@/lib/access';

export const POST = withApi(async (req, { params }) => {
  const h = await ctxOf(req);
  return json(await cancelBooking(idParam((await params).id), h.ctx), 200, h.setCookies);
});
