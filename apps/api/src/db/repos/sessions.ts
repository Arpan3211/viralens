import type { DB } from '../index.ts';
import { newId, nowIso, sha256 } from '../../util/ids.ts';

export interface SessionRow {
  id: string;
  user_id: string;
  created_at: string;
  expires_at: string;
  last_seen_at: string;
  user_agent: string | null;
}

/** Returns the raw token for the cookie; only its hash is persisted. */
export function createSession(database: DB, userId: string, ttlDays: number, userAgent?: string): string {
  const token = `${newId()}.${newId()}`;
  const now = Date.now();
  const expires = new Date(now + ttlDays * 24 * 60 * 60 * 1000).toISOString();
  database
    .prepare(
      'INSERT INTO sessions (id, user_id, created_at, expires_at, last_seen_at, user_agent) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(sha256(token), userId, new Date(now).toISOString(), expires, new Date(now).toISOString(), userAgent ?? null);
  return token;
}

export function findSession(database: DB, token: string): SessionRow | undefined {
  const row = database.prepare('SELECT * FROM sessions WHERE id = ?').get(sha256(token)) as SessionRow | undefined;
  if (!row) return undefined;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    database.prepare('DELETE FROM sessions WHERE id = ?').run(row.id);
    return undefined;
  }
  return row;
}

export function touchSession(database: DB, id: string): void {
  database.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(nowIso(), id);
}

export function destroySession(database: DB, token: string): void {
  database.prepare('DELETE FROM sessions WHERE id = ?').run(sha256(token));
}

export function destroyAllSessionsForUser(database: DB, userId: string): void {
  database.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}
