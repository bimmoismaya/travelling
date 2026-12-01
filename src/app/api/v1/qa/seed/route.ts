import { withApi } from '@/lib/errors';
import { json } from '@/lib/http';
import { requireQaAdmin, seed } from '@/lib/qa';

export const POST = withApi(async (req) => {
  await requireQaAdmin(req);
  return json(await seed());
});
