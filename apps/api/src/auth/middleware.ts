import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.ts';
import { db } from '../db/index.ts';
import { findSession, touchSession } from '../db/repos/sessions.ts';
import { findUserById, type UserRow } from '../db/repos/users.ts';
import { unauthorized } from '../http/errors.ts';

export const SESSION_COOKIE = 'ml_session';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: UserRow;
      sessionToken?: string;
    }
  }
}

export function readSessionToken(req: Request): string | null {
  const cookie = (req.cookies ?? {})[SESSION_COOKIE];
  return typeof cookie === 'string' && cookie.length > 0 ? cookie : null;
}

/**
 * Resolves the session on every request. There is no cached "logged in" state
 * outside the database, so deleting a session row revokes access immediately.
 */
export function attachUser(req: Request, _res: Response, next: NextFunction): void {
  const token = readSessionToken(req);
  if (!token) return next();
  const session = findSession(db(), token);
  if (!session) return next();
  const user = findUserById(db(), session.user_id);
  if (!user) return next();
  touchSession(db(), session.id);
  req.user = user;
  req.sessionToken = token;
  next();
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) return next(unauthorized());
  next();
}

export function sessionCookieOptions(maxAgeSeconds: number) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: config.isProd,
    path: '/',
    maxAge: maxAgeSeconds * 1000,
  };
}

/**
 * Cookie-authenticated writes are checked against the expected origin. SameSite
 * covers most cross-site posts; this closes the gap when the API is reachable
 * directly on another host or port.
 */
export function originGuard(req: Request, _res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const origin = req.get('origin');
  if (!origin) return next(); // same-origin navigation, curl, server-side calls
  const allowed = new Set([config.webOrigin, `http://localhost:${config.port}`, `http://127.0.0.1:${config.port}`]);
  if (allowed.has(origin)) return next();
  return next(unauthorized('Cross-origin request refused.'));
}
