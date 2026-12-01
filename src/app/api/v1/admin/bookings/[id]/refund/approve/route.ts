import { withApi } from '@/lib/errors';
import { idParam, json } from '@/lib/http';
import { requireAdmin } from '@/lib/auth';
import { decideRefund } from '@/lib/domain/bookings';

export const POST = withApi(async (req, { params }) => {
  const s = await requireAdmin(req);
  return json(await decideRefund(idParam((await params).id), s.userId, { approve: true }));
});
