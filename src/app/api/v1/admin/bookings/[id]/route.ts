import { withApi } from '@/lib/errors';
import { idParam, json } from '@/lib/http';
import { requireAdmin } from '@/lib/auth';
import { adminBooking } from '@/lib/domain/bookings';

export const GET = withApi(async (req, { params }) => {
  await requireAdmin(req);
  return json(await adminBooking(idParam((await params).id)));
});
