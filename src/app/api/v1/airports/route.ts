import { withApi } from '@/lib/errors';
import { json } from '@/lib/http';
import { searchAirports } from '@/lib/domain/search';

export const GET = withApi(async (req) => json(await searchAirports(new URL(req.url).searchParams.get('q') ?? '')));
