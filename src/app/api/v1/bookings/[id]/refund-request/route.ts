import { withApi } from '@/lib/errors';
import { body, idParam, json } from '@/lib/http';
import { refundRequestSchema } from '@/lib/schemas';
import { requestRefund } from '@/lib/domain/bookings';
import { ctxOf } from '@/lib/access';

export const POST = withApi(async (req, { params }) => {
  const h = await ctxOf(req);
  const { reason } = await body(req, refundRequestSchema);
  return json(await requestRefund(idParam((await params).id), reason, h.ctx), 200, h.setCookies);
});
