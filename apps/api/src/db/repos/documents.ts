import type { DB } from '../index.ts';
import { newId, nowIso } from '../../util/ids.ts';
import type { DocumentDetail, DocumentSummary, DocumentVersionSummary, VersionStatus } from '@marginalia/shared';

export interface VersionRow {
  id: string;
  document_id: string;
  user_id: string;
  version_no: number;
  filename: string;
  mime: string;
  byte_size: number;
  sha256: string;
  storage_path: string | null;
  page_count: number | null;
  status: VersionStatus;
  error: string | null;
  injection_flags: string | null;
  chunk_count: number;
  created_at: string;
  superseded_at: string | null;
}

export interface DocumentRow {
  id: string;
  user_id: string;
  title: string;
  filename_key: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

/**
 * Two uploads are "the same document" when their filenames normalise the same
 * way: case, punctuation, spacing and the extension are ignored, so
 * "Q3 Policy (final).pdf" and "q3-policy-final.pdf" collide on purpose. The API
 * never merges silently: a collision comes back as a 409 and the user picks
 * replace or keep.
 */
export function normaliseFilenameKey(filename: string): string {
  const base = filename.replace(/\.[a-z0-9]{1,5}$/i, '');
  const key = base
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
  return key || 'untitled';
}

export function findActiveDocumentByKey(database: DB, userId: string, key: string): DocumentRow | undefined {
  return database
    .prepare('SELECT * FROM documents WHERE user_id = ? AND filename_key = ? AND deleted_at IS NULL')
    .get(userId, key) as DocumentRow | undefined;
}

export function findDocument(database: DB, userId: string, documentId: string): DocumentRow | undefined {
  return database
    .prepare('SELECT * FROM documents WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
    .get(documentId, userId) as DocumentRow | undefined;
}

export function currentVersion(database: DB, userId: string, documentId: string): VersionRow | undefined {
  return database
    .prepare('SELECT * FROM document_versions WHERE document_id = ? AND user_id = ? AND superseded_at IS NULL')
    .get(documentId, userId) as VersionRow | undefined;
}

function parseFlags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

interface JoinedRow extends VersionRow {
  doc_title: string;
  doc_created_at: string;
  doc_updated_at: string;
}

const LIST_SQL = `
  SELECT d.title AS doc_title, d.created_at AS doc_created_at, d.updated_at AS doc_updated_at,
         v.*
  FROM documents d
  LEFT JOIN document_versions v ON v.document_id = d.id AND v.superseded_at IS NULL
  WHERE d.user_id = ? AND d.deleted_at IS NULL
  ORDER BY d.updated_at DESC`;

function toSummary(row: JoinedRow): DocumentSummary {
  return {
    id: row.document_id,
    title: row.doc_title,
    currentVersion: row.version_no ?? 0,
    status: (row.status ?? 'queued') as VersionStatus,
    pageCount: row.page_count ?? null,
    chunkCount: row.chunk_count ?? 0,
    byteSize: row.byte_size ?? 0,
    createdAt: row.doc_created_at,
    updatedAt: row.doc_updated_at,
    injectionFlags: parseFlags(row.injection_flags),
    error: row.error ?? null,
  };
}

export function listDocuments(database: DB, userId: string): DocumentSummary[] {
  return (database.prepare(LIST_SQL).all(userId) as JoinedRow[]).map(toSummary);
}

export function listVersions(database: DB, userId: string, documentId: string): DocumentVersionSummary[] {
  const rows = database
    .prepare('SELECT * FROM document_versions WHERE document_id = ? AND user_id = ? ORDER BY version_no DESC')
    .all(documentId, userId) as VersionRow[];
  return rows.map((v) => ({
    id: v.id,
    versionNo: v.version_no,
    filename: v.filename,
    pageCount: v.page_count,
    chunkCount: v.chunk_count,
    byteSize: v.byte_size,
    status: v.status,
    error: v.error,
    createdAt: v.created_at,
    supersededAt: v.superseded_at,
  }));
}

export function getDocumentDetail(database: DB, userId: string, documentId: string): DocumentDetail | null {
  const doc = findDocument(database, userId, documentId);
  if (!doc) return null;
  const row = database
    .prepare(
      `SELECT d.title AS doc_title, d.created_at AS doc_created_at, d.updated_at AS doc_updated_at, v.*
       FROM documents d
       LEFT JOIN document_versions v ON v.document_id = d.id AND v.superseded_at IS NULL
       WHERE d.id = ? AND d.user_id = ? AND d.deleted_at IS NULL`,
    )
    .get(documentId, userId) as JoinedRow | undefined;
  if (!row) return null;
  return { ...toSummary(row), versions: listVersions(database, userId, documentId) };
}

export interface NewVersionInput {
  documentId: string;
  userId: string;
  filename: string;
  mime: string;
  byteSize: number;
  sha256: string;
  storagePath: string | null;
}

export function createDocument(database: DB, userId: string, title: string, filenameKey: string): DocumentRow {
  const now = nowIso();
  const row: DocumentRow = {
    id: newId('doc'),
    user_id: userId,
    title,
    filename_key: filenameKey,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  database
    .prepare(
      'INSERT INTO documents (id, user_id, title, filename_key, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, NULL)',
    )
    .run(row.id, row.user_id, row.title, row.filename_key, row.created_at, row.updated_at);
  return row;
}

export function addVersion(database: DB, input: NewVersionInput): VersionRow {
  const nextNo =
    ((
      database.prepare('SELECT MAX(version_no) AS n FROM document_versions WHERE document_id = ?').get(input.documentId) as {
        n: number | null;
      }
    ).n ?? 0) + 1;
  const row: VersionRow = {
    id: newId('ver'),
    document_id: input.documentId,
    user_id: input.userId,
    version_no: nextNo,
    filename: input.filename,
    mime: input.mime,
    byte_size: input.byteSize,
    sha256: input.sha256,
    storage_path: input.storagePath,
    page_count: null,
    status: 'queued',
    error: null,
    injection_flags: null,
    chunk_count: 0,
    created_at: nowIso(),
    superseded_at: null,
  };
  database
    .prepare(
      `INSERT INTO document_versions
        (id, document_id, user_id, version_no, filename, mime, byte_size, sha256, storage_path,
         page_count, status, error, injection_flags, chunk_count, created_at, superseded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'queued', NULL, NULL, 0, ?, NULL)`,
    )
    .run(
      row.id,
      row.document_id,
      row.user_id,
      row.version_no,
      row.filename,
      row.mime,
      row.byte_size,
      row.sha256,
      row.storage_path,
      row.created_at,
    );
  database
    .prepare('UPDATE documents SET updated_at = ? WHERE id = ? AND user_id = ?')
    .run(nowIso(), row.document_id, input.userId);
  return row;
}

/** Returns the versions that just stopped being current. */
export function markSuperseded(database: DB, userId: string, documentId: string, exceptVersionId: string): VersionRow[] {
  const stale = database
    .prepare(
      'SELECT * FROM document_versions WHERE document_id = ? AND user_id = ? AND superseded_at IS NULL AND id != ?',
    )
    .all(documentId, userId, exceptVersionId) as VersionRow[];
  const now = nowIso();
  for (const row of stale) {
    database
      .prepare('UPDATE document_versions SET superseded_at = ? WHERE id = ? AND user_id = ?')
      .run(now, row.id, userId);
  }
  return stale;
}

export function setVersionStatus(
  database: DB,
  userId: string,
  versionId: string,
  status: VersionStatus,
  patch: { error?: string | null; pageCount?: number | null; chunkCount?: number; injectionFlags?: string[] } = {},
): void {
  const sets: string[] = ['status = ?'];
  const args: unknown[] = [status];
  if (patch.error !== undefined) {
    sets.push('error = ?');
    args.push(patch.error);
  }
  if (patch.pageCount !== undefined) {
    sets.push('page_count = ?');
    args.push(patch.pageCount);
  }
  if (patch.chunkCount !== undefined) {
    sets.push('chunk_count = ?');
    args.push(patch.chunkCount);
  }
  if (patch.injectionFlags !== undefined) {
    sets.push('injection_flags = ?');
    args.push(JSON.stringify(patch.injectionFlags));
  }
  args.push(versionId, userId);
  database.prepare(`UPDATE document_versions SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).run(...(args as never[]));
}

export function setVersionStoragePath(database: DB, userId: string, versionId: string, storagePath: string | null): void {
  database
    .prepare('UPDATE document_versions SET storage_path = ? WHERE id = ? AND user_id = ?')
    .run(storagePath, versionId, userId);
}

export function getVersion(database: DB, userId: string, versionId: string): VersionRow | undefined {
  return database
    .prepare('SELECT * FROM document_versions WHERE id = ? AND user_id = ?')
    .get(versionId, userId) as VersionRow | undefined;
}

/** Hard delete of the document row; children follow via ON DELETE CASCADE. */
export function deleteDocumentRow(database: DB, userId: string, documentId: string): void {
  database.prepare('DELETE FROM documents WHERE id = ? AND user_id = ?').run(documentId, userId);
}

export function savePageText(database: DB, versionId: string, pages: Array<{ page: number; text: string }>): void {
  const stmt = database.prepare('INSERT OR REPLACE INTO document_pages (version_id, page_no, text) VALUES (?, ?, ?)');
  for (const p of pages) stmt.run(versionId, p.page, p.text);
}

export function getPageText(
  database: DB,
  userId: string,
  versionId: string,
  pages: number[],
): Array<{ page: number; text: string }> {
  const owned = database.prepare('SELECT id FROM document_versions WHERE id = ? AND user_id = ?').get(versionId, userId);
  if (!owned) return [];
  const placeholders = pages.length ? pages.map(() => '?').join(',') : 'NULL';
  const rows = database
    .prepare(`SELECT page_no, text FROM document_pages WHERE version_id = ? AND page_no IN (${placeholders}) ORDER BY page_no`)
    .all(versionId, ...pages) as Array<{ page_no: number; text: string }>;
  return rows.map((r) => ({ page: r.page_no, text: r.text }));
}
