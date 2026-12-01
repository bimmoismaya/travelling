import { withApi } from '@/lib/errors';
import { requireQaAdmin, reset } from '@/lib/qa';

export const POST = withApi(async (req) => {
  await requireQaAdmin(req);
  await reset();
  return new Response(null, { status: 204 });
});
