import { withApi } from '@/lib/errors';
import { body, json } from '@/lib/http';
import { createBookingSchema } from '@/lib/schemas';
import { createBooking } from '@/lib/domain/bookings';
import { ctxOf, ensureGuest, grantAccess } from '@/lib/access';

export const POST = withApi(async (req) => {
  const h = await ctxOf(req);
  const input = await body(req, createBookingSchema);
  ensureGuest(h);
  const booking = await createBooking(input, h.ctx);
  await grantAccess(h, booking.id);
  return json(booking, 201, h.setCookies);
});
