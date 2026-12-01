import { withApi } from '@/lib/errors';
import { body, idParam, json } from '@/lib/http';
import { passengersSchema } from '@/lib/schemas';
import { setPassengers } from '@/lib/domain/bookings';
import { ctxOf } from '@/lib/access';

export const PUT = withApi(async (req, { params }) => {
  const h = await ctxOf(req);
  return json(await setPassengers(idParam((await params).id), await body(req, passengersSchema), h.ctx), 200, h.setCookies);
});
