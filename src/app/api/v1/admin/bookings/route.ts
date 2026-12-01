import { withApi } from '@/lib/errors';
import { json } from '@/lib/http';
import { requireAdmin } from '@/lib/auth';
import { adminListSchema } from '@/lib/schemas';
import { adminList } from '@/lib/domain/bookings';

export const GET = withApi(async (req) => {
  await requireAdmin(req);
  const q = Object.fromEntries(new URL(req.url).searchParams);
  return json(await adminList(adminListSchema.parse(q)));
});
