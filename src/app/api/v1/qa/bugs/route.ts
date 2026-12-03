import { withApi } from '@/lib/errors';
import { json } from '@/lib/http';
import { activeBugCount } from '@/lib/bugs';
import { requireQaAdmin } from '@/lib/qa';

export const GET = withApi(async (req) => {
  await requireQaAdmin(req);
  return json({ active_count: activeBugCount() });
});
