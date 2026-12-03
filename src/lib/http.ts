import { NextResponse } from 'next/server';
import type { z } from 'zod';
import { AppError } from './errors';

export function json(data: unknown, status = 200, setCookies: string[] = []) {
  const res = NextResponse.json(data, { status });
  for (const c of setCookies) res.headers.append('set-cookie', c);
  return res;
}

export async function body<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new AppError('VALIDATION_FAILED', 'JSON tidak valid', { field: 'body', reason: 'invalid_json' });
  }
  return schema.parse(raw);
}

export const clientIp = (req: Request) => req.headers.get('x-forwarded-for')?.split(',')[0].trim() ?? 'local';

const UUID =/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Id bukan uuid = tidak ada (404), bukan 500 dari Postgres. */
export function idParam(id: string): string {
  if (!UUID.test(id)) throw new AppError('NOT_FOUND', 'Pesanan tidak ditemukan');
  return id;
}
