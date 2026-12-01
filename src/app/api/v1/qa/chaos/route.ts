import { withApi } from '@/lib/errors';
import { body, json } from '@/lib/http';
import { chaosSchema, getChaos, requireQaAdmin, setChaos } from '@/lib/qa';

export const GET = withApi(async (req) => {
  await requireQaAdmin(req);
  return json(await getChaos());
});

export const PUT = withApi(async (req) => {
  await requireQaAdmin(req);
  return json(await setChaos(await body(req, chaosSchema)));
});
