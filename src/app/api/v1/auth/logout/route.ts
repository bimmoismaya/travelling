import { withApi } from '@/lib/errors';
import { clearSessionCookie } from '@/lib/auth';

export const POST = withApi(async () => new Response(null, { status: 204, headers: { 'set-cookie': clearSessionCookie } }));
