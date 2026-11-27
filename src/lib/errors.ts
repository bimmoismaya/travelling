import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { ZodError } from 'zod';
import { log } from './log';
import { qaMode } from './env';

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

/** Pembungkus route handler: request_id, format error seragam, log terstruktur. */
export function withApi(handler: Handler) {
  return async (req: Request, ctx: { params: Promise<Record<string, string>> }) => {
    const requestId = randomUUID();
    try {
      const res = await handler(req, ctx, requestId);
      res.headers.set('x-request-id', requestId);
      return res;
    } catch (e) {
      let err: AppError;
      if (e instanceof AppError) err = e;
      else if (e instanceof ZodError) err = new AppError('VALIDATION_FAILED', 'Input tidak valid', e.issues);
      else {
        log('error', 'unhandled', { request_id: requestId, name: (e as Error).name });
        err = new AppError('INTERNAL_ERROR', 'Terjadi kesalahan');
      }
      return NextResponse.json(
        { code: err.code, message: err.message, details: err.details, request_id: requestId },
        { status: ERROR_STATUS[err.code], headers: { 'x-request-id': requestId } },
      );
    }
  };
}

/** Semua /qa/* dan panel QA: 404 bila QA_MODE mati. Panggil di tiap endpoint. */
export function requireQaMode(): void {
  if (!qaMode()) throw new AppError('NOT_FOUND', 'Tidak ditemukan');
}
