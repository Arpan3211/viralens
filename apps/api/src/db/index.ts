import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from '../config.ts';
import { log } from '../logger.ts';

export type DB = Database.Database;

const SCHEMA = fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

export function openDatabase(file: string): DB {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  db.exec(SCHEMA);
  return db;
}

let instance: DB | null = null;

export function db(): DB {
  if (!instance) {
    instance = openDatabase(config.dbPath);
    log.info('database ready', { path: config.dbPath });
  }
  return instance;
}

export function setDbForTests(next: DB): void {
  instance = next;
}

export function closeDb(): void {
  instance?.close();
  instance = null;
}
