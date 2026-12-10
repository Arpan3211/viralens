import type { NextFunction, Request, Response } from 'express';
import { log } from '../logger.ts';

export class HttpError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (m: string, d?: unknown) => new HttpError(400, 'bad_request', m, d);
export const unauthorized = (m = 'Sign in to continue.') => new HttpError(401, 'unauthorized', m);
export const notFound = (m = 'Not found.') => new HttpError(404, 'not_found', m);
export const conflict = (m: string, d?: unknown) => new HttpError(409, 'conflict', m, d);
export const tooLarge = (m: string) => new HttpError(413, 'too_large', m);
export const tooMany = (m = 'Too many requests. Try again shortly.') => new HttpError(429, 'rate_limited', m);

/**
 * Anything a user's document or the model says never reaches the client as a
 * stack trace. Unknown errors become a 500 with a generic message and an id the
 * server log can be searched for.
 */
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    return;
  }
  const anyErr = err as { type?: string; message?: string; code?: string };
  if (anyErr?.type === 'entity.too.large' || anyErr?.code === 'LIMIT_FILE_SIZE') {
    res.status(413).json({ error: { code: 'too_large', message: 'That file is larger than the upload limit.' } });
    return;
  }
  const incident = Math.random().toString(36).slice(2, 10);
  log.error('unhandled error', { incident, message: anyErr?.message ?? String(err), stack: (err as Error)?.stack });
  res.status(500).json({ error: { code: 'internal', message: `Something went wrong (ref ${incident}).` } });
}

export function asyncRoute<T extends (req: Request, res: Response, next: NextFunction) => Promise<unknown>>(fn: T) {
  return (req: Request, res: Response, next: NextFunction) => {
    void fn(req, res, next).catch(next);
  };
}
