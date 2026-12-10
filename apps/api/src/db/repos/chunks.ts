import type { DB } from '../index.ts';
import { newId, nowIso } from '../../util/ids.ts';

export interface ChunkInsert {
  ordinal: number;
  pageFrom: number;
  pageTo: number;
  section: string | null;
  kind: 'text' | 'table';
  content: string;
  embedInput: string;
  tokenEstimate: number;
  flags: string[];
  vector: Float32Array | null;
}

export interface ChunkRow {
  id: string;
  user_id: string;
  document_id: string;
  version_id: string;
  ordinal: number;
  page_from: number;
  page_to: number;
  section: string | null;
  kind: 'text' | 'table';
  content: string;
  token_estimate: number;
  flags: string | null;
  document_title: string;
  version_no: number;
}

const CHUNK_WITH_META = `
  SELECT c.*, d.title AS document_title, v.version_no AS version_no
  FROM chunks c
  JOIN documents d ON d.id = c.document_id
  JOIN document_versions v ON v.id = c.version_id`;

/**
 * Only chunks belonging to the current, live version of a live document are
 * ever visible. Superseded versions have their chunks deleted outright, so this
 * join is a second lock on the same door rather than the only one.
 */
const LIVE = `d.deleted_at IS NULL AND v.superseded_at IS NULL`;

export function insertChunks(
  database: DB,
  userId: string,
  documentId: string,
  versionId: string,
  rows: ChunkInsert[],
  embeddingModel: string,
): string[] {
  const insertChunk = database.prepare(
    `INSERT INTO chunks (id, user_id, document_id, version_id, ordinal, page_from, page_to, section, kind,
                         content, embed_input, token_estimate, flags, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertFts = database.prepare('INSERT INTO chunks_fts (content, chunk_id, user_id) VALUES (?, ?, ?)');
  const insertVector = database.prepare(
    'INSERT INTO chunk_vectors (chunk_id, user_id, dim, vector, model) VALUES (?, ?, ?, ?, ?)',
  );
  const ids: string[] = [];
  const now = nowIso();
  const tx = database.transaction(() => {
    for (const row of rows) {
      const id = newId('chk');
      ids.push(id);
      insertChunk.run(
        id,
        userId,
        documentId,
        versionId,
        row.ordinal,
        row.pageFrom,
        row.pageTo,
        row.section,
        row.kind,
        row.content,
        row.embedInput,
        row.tokenEstimate,
        JSON.stringify(row.flags),
        now,
      );
      insertFts.run(row.content, id, userId);
      if (row.vector) {
        const buf = Buffer.from(row.vector.buffer, row.vector.byteOffset, row.vector.byteLength);
        insertVector.run(id, userId, row.vector.length, buf, embeddingModel);
      }
    }
  });
  tx();
  return ids;
}

/**
 * Removes a version's searchable content: the FTS rows, the vectors (cascade)
 * and the chunks themselves. Returns how many chunks went, for the audit log.
 */
export function deleteChunksForVersion(database: DB, userId: string, versionId: string): number {
  const ids = (
    database.prepare('SELECT id FROM chunks WHERE version_id = ? AND user_id = ?').all(versionId, userId) as Array<{
      id: string;
    }>
  ).map((r) => r.id);
  if (!ids.length) return 0;
  const delFts = database.prepare('DELETE FROM chunks_fts WHERE chunk_id = ?');
  const tx = database.transaction(() => {
    for (const id of ids) delFts.run(id);
    database.prepare('DELETE FROM chunks WHERE version_id = ? AND user_id = ?').run(versionId, userId);
  });
  tx();
  return ids.length;
}

export interface FtsHit {
  chunk_id: string;
  score: number;
}

export function ftsSearch(database: DB, userId: string, matchQuery: string, limit: number): FtsHit[] {
  if (!matchQuery) return [];
  return database
    .prepare(
      `SELECT chunk_id, bm25(chunks_fts) AS score
       FROM chunks_fts
       WHERE chunks_fts MATCH ? AND user_id = ?
       ORDER BY score
       LIMIT ?`,
    )
    .all(matchQuery, userId, limit) as FtsHit[];
}

export function getChunksByIds(database: DB, userId: string, ids: string[]): ChunkRow[] {
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  return database
    .prepare(`${CHUNK_WITH_META} WHERE c.user_id = ? AND c.id IN (${placeholders}) AND ${LIVE}`)
    .all(userId, ...ids) as ChunkRow[];
}

export interface VectorIndex {
  ids: string[];
  dim: number;
  matrix: Float32Array;
}

export function loadVectorIndex(database: DB, userId: string): VectorIndex {
  const rows = database
    .prepare(
      `SELECT cv.chunk_id AS id, cv.dim AS dim, cv.vector AS vector
       FROM chunk_vectors cv
       JOIN chunks c ON c.id = cv.chunk_id
       JOIN documents d ON d.id = c.document_id
       JOIN document_versions v ON v.id = c.version_id
       WHERE cv.user_id = ? AND ${LIVE}`,
    )
    .all(userId) as Array<{ id: string; dim: number; vector: Buffer }>;
  if (!rows.length) return { ids: [], dim: 0, matrix: new Float32Array(0) };
  const dim = rows[0].dim;
  const usable = rows.filter((r) => r.dim === dim);
  const matrix = new Float32Array(usable.length * dim);
  usable.forEach((row, i) => {
    const view = new Float32Array(row.vector.buffer, row.vector.byteOffset, row.dim);
    matrix.set(view, i * dim);
  });
  return { ids: usable.map((r) => r.id), dim, matrix };
}

export function countChunksForVersion(database: DB, userId: string, versionId: string): number {
  const row = database
    .prepare('SELECT COUNT(*) AS n FROM chunks WHERE version_id = ? AND user_id = ?')
    .get(versionId, userId) as { n: number };
  return row.n;
}

export function sampleChunks(database: DB, userId: string, versionId: string, limit = 5): ChunkRow[] {
  return database
    .prepare(`${CHUNK_WITH_META} WHERE c.user_id = ? AND c.version_id = ? ORDER BY c.ordinal LIMIT ?`)
    .all(userId, versionId, limit) as ChunkRow[];
}
