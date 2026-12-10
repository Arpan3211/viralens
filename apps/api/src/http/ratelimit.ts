import type { NextFunction, Request, Response } from 'express';
import { tooMany } from './errors.ts';

/**
 * In-process fixed window. Good enough for one node and for the take-home's
 * scale; behind more than one instance this belongs in Redis, because otherwise
 * the limit multiplies by the number of instances.
 */
export function rateLimit(options: { windowMs: number; max: number; key?: (req: Request) => string }) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  const keyOf = options.key ?? ((req: Request) => req.ip ?? 'unknown');

  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) if (entry.resetAt <= now) hits.delete(key);
  }, options.windowMs).unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const key = keyOf(req);
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }
    entry.count++;
    if (entry.count > options.max) {
      const retry = Math.ceil((entry.resetAt - now) / 1000);
      res.setHeader('retry-after', String(retry));
      next(tooMany(`Too many requests. Try again in ${retry}s.`));
      return;
    }
    next();
  };
}
