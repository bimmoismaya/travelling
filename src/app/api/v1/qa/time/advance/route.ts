import { z } from 'zod';
import { withApi } from '@/lib/errors';
import { body, json } from '@/lib/http';
import { advanceTime, requireQaAdmin } from '@/lib/qa';

export const POST = withApi(async (req) => {
  await requireQaAdmin(req);
  const { minutes } = await body(req, z.object({ minutes: z.number().int().min(1).max(10080) }));
  return json(await advanceTime(minutes));
});
