import type { DB } from '../index.ts';
import { newId, nowIso } from '../../util/ids.ts';

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  created_at: string;
}

export function createUser(database: DB, email: string, passwordHash: string): UserRow {
  const row: UserRow = {
    id: newId('usr'),
    email: email.trim().toLowerCase(),
    password_hash: passwordHash,
    created_at: nowIso(),
  };
  database
    .prepare('INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)')
    .run(row.id, row.email, row.password_hash, row.created_at);
  return row;
}

export function findUserByEmail(database: DB, email: string): UserRow | undefined {
  return database
    .prepare('SELECT * FROM users WHERE email = ?')
    .get(email.trim().toLowerCase()) as UserRow | undefined;
}

export function findUserById(database: DB, id: string): UserRow | undefined {
  return database.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
}

/**
 * Deleting an account takes the documents with it: with foreign_keys ON, this
 * one statement cascades users -> documents -> versions -> pages -> chunks ->
 * vectors. Files on disk are removed by the caller first.
 */
export function deleteUser(database: DB, userId: string): void {
  database.prepare('DELETE FROM users WHERE id = ?').run(userId);
}
