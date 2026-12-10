import { Router, type Request } from 'express';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { createUser, deleteUser, findUserByEmail } from '../db/repos/users.ts';
import { destroyAllSessionsForUser, destroySession, createSession } from '../db/repos/sessions.ts';
import { hashPassword, passwordProblem, verifyPassword } from '../auth/passwords.ts';
import { requireAuth, sessionCookieOptions, SESSION_COOKIE } from '../auth/middleware.ts';
import { asyncRoute, badRequest, conflict, unauthorized } from '../http/errors.ts';
import { rateLimit } from '../http/ratelimit.ts';
import { config } from '../config.ts';
import { removeUserFiles } from '../storage.ts';
import { newId, nowIso } from '../util/ids.ts';
import { log } from '../logger.ts';

export const authRouter = Router();

const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(320),
  password: z.string().min(1).max(200),
});

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30 });

function startSession(userId: string, req: Request): string {
  return createSession(db(), userId, config.sessionTtlDays, req.get('user-agent') ?? undefined);
}

authRouter.post(
  '/signup',
  authLimiter,
  asyncRoute(async (req, res) => {
  const parsed = credentials.safeParse(req.body);
  if (!parsed.success) throw badRequest('Enter an email address and a password.');
  const { email, password } = parsed.data;
  const problem = passwordProblem(password);
  if (problem) throw badRequest(problem);
  if (findUserByEmail(db(), email)) {
    // Deliberately the same shape as a validation error, so signup cannot be
    // used to enumerate which addresses already have accounts.
    throw conflict('That email cannot be used to create an account. Try signing in instead.');
  }
  const user = createUser(db(), email, await hashPassword(password));
  const token = startSession(user.id, req);
  res.cookie(SESSION_COOKIE, token, sessionCookieOptions(config.sessionTtlDays * 86400));
    res.status(201).json({ user: { id: user.id, email: user.email, createdAt: user.created_at } });
  }),
);

authRouter.post(
  '/login',
  authLimiter,
  asyncRoute(async (req, res) => {
  const parsed = credentials.safeParse(req.body);
  if (!parsed.success) throw badRequest('Enter an email address and a password.');
  const { email, password } = parsed.data;
  const user = findUserByEmail(db(), email);
  const ok = user ? await verifyPassword(password, user.password_hash) : false;
  if (!user || !ok) throw unauthorized('That email and password do not match.');
  const token = startSession(user.id, req);
  res.cookie(SESSION_COOKIE, token, sessionCookieOptions(config.sessionTtlDays * 86400));
    res.json({ user: { id: user.id, email: user.email, createdAt: user.created_at } });
  }),
);

authRouter.post('/logout', (req, res) => {
  if (req.sessionToken) destroySession(db(), req.sessionToken);
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.json({ ok: true });
});

authRouter.get('/me', (req, res) => {
  if (!req.user) throw unauthorized();
  res.json({ user: { id: req.user.id, email: req.user.email, createdAt: req.user.created_at } });
});

/**
 * "When I delete something, I expect it to be gone" applies to the account too:
 * every document, every chunk, every vector, every uploaded file and every
 * session. The audit row that records the deletion holds no content.
 */
authRouter.delete('/account', requireAuth, (req, res) => {
  const userId = req.user!.id;
  const files = removeUserFiles(userId);
  destroyAllSessionsForUser(db(), userId);
  deleteUser(db(), userId);
  db()
    .prepare('INSERT INTO audit_log (id, user_id, action, subject, meta, created_at) VALUES (?, NULL, ?, NULL, ?, ?)')
    .run(newId('aud'), 'account.delete', JSON.stringify({ files }), nowIso());
  log.info('account deleted', { userId });
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.json({ ok: true });
});
