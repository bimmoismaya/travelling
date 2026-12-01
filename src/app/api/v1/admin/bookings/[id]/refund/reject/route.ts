import { withApi } from '@/lib/errors';
import { body, idParam, json } from '@/lib/http';
import { requireAdmin } from '@/lib/auth';
import { refundRejectSchema } from '@/lib/schemas';
import { decideRefund } from '@/lib/domain/bookings';

export const POST = withApi(async (req, { params }) => {
  const s = await requireAdmin(req);
  const { reason } = await body(req, refundRejectSchema);
  return json(await decideRefund(idParam((await params).id), s.userId, { approve: false, reason }), 200);
});
