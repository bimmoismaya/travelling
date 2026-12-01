import { withApi } from '@/lib/errors';
import { json } from '@/lib/http';
import { meBookingsSchema } from '@/lib/schemas';
import { adminList } from '@/lib/domain/bookings';
import { getSession } from '@/lib/auth';

export const GET = withApi(async (req) => {
  const { session } = await getSession(req, true);
  const f = meBookingsSchema.parse(Object.fromEntries(new URL(req.url).searchParams));
  const r = await adminList({ ...f, userId: session!.userId });
  return json({ ...r, items: r.items.map(({ contact_email: _c, owner: _o, ...i }) => i) });
});
