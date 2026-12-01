import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { ZodError } from 'zod';
import { log } from './log';
import { qaMode } from './env';
import { pool } from './db';

export const ERROR_STATUS = {
  VALIDATION_FAILED: 400,
  PASSENGERS_INCOMPLETE: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  PRICE_CHANGED: 409,
  SOLD_OUT: 409,
  INVALID_STATE: 409,
  TOO_MANY_PENDING: 409,
  REFUND_NOT_ALLOWED: 409,
  EMAIL_TAKEN: 409,
  HOLD_EXPIRED: 410,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export class AppError extends Error {
  constructor(
    public code: ErrorCode,
    message?: string,
    public details: unknown = null,
  ) {
    super(message ?? code);
  }
}

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }, requestId: string) => Promise<Response>;

/** Chaos (FR-Q3): hanya saat QA_MODE, tidak untuk /qa/* dan /auth/*. Dibaca dari DB tiap request, tanpa cache. */
async function applyChaos(req: Request): Promise<void> {
  if (!qaMode()) return;
  const path = new URL(req.url).pathname;
  if (/^\/api\/v1\/(qa|auth)(\/|$)/.test(path)) return;
  const { rows } = await pool().query('SELECT latency_ms, error_rate::float AS e FROM qa_settings WHERE id = 1');
  const { latency_ms, e } = rows[0];
  if (latency_ms > 0) await new Promise((r) => setTimeout(r, latency_ms));
  if (e > 0 && Math.random() < e) throw new AppError('INTERNAL_ERROR', 'Terjadi kesalahan');
}

/** Pembungkus route handler: request_id, format error seragam, log terstruktur. */
export function withApi(handler: Handler) {
  return async (req: Request, ctx: { params: Promise<Record<string, string>> }) => {
    const requestId = randomUUID();
    try {
      await applyChaos(req);
      const res = await handler(req, ctx, requestId);
      res.headers.set('x-request-id', requestId);
      return res;
    } catch (e) {
      let err: AppError;
      if (e instanceof AppError) err = e;
      else if (e instanceof ZodError) {
        const i = e.issues[0];
        const field = i.path.map((k, n) => (typeof k === 'number' ? `[${k}]` : n ? `.${String(k)}` : String(k))).join('');
        err = new AppError('VALIDATION_FAILED', 'Input tidak valid', { field, reason: i.code });
      }
      else {
        log('error', 'unhandled', { request_id: requestId, name: (e as Error).name });
        err = new AppError('INTERNAL_ERROR', 'Terjadi kesalahan');
      }
      return NextResponse.json(
        { code: err.code, message: err.message, details: err.details, request_id: requestId },
        { status: ERROR_STATUS[err.code], headers: { 'x-request-id': requestId, ...(err.code === 'RATE_LIMITED' ? { 'retry-after': '60' } : {}) } },
      );
    }
  };
}

/** Semua /qa/* dan panel QA: 404 bila QA_MODE mati. Panggil di tiap endpoint. */
export function requireQaMode(): void {
  if (!qaMode()) throw new AppError('NOT_FOUND', 'Tidak ditemukan');
}
