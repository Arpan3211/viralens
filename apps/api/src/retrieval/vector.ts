import type { DB } from '../db/index.ts';
import { loadVectorIndex, type VectorIndex } from '../db/repos/chunks.ts';
import { dot } from '../ai/embeddings.ts';

interface Entry {
  index: VectorIndex;
  loadedAt: number;
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map<string, Entry>();

export function invalidateVectorCache(userId?: string): void {
  if (userId) cache.delete(userId);
  else cache.clear();
}

function getIndex(database: DB, userId: string): VectorIndex {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.loadedAt < CACHE_TTL_MS) return hit.index;
  const index = loadVectorIndex(database, userId);
  cache.set(userId, { index, loadedAt: Date.now() });
  return index;
}

/**
 * Exact cosine scan over the user's own chunks.
 *
 * A single user's library is thousands of chunks, not millions, so an exact scan
 * is a few milliseconds and has none of the recall loss of an approximate index.
 * The moment a library is large enough for this to hurt, this function is the
 * only thing that changes: swap in sqlite-vec or pgvector behind the same
 * signature. There is deliberately no shared index across users, because a
 * shared index is where a tenancy bug hides.
 */
export function vectorSearch(
  database: DB,
  userId: string,
  queryVector: Float32Array,
  limit: number,
): Array<{ chunkId: string; score: number }> {
  const index = getIndex(database, userId);
  if (!index.ids.length || index.dim !== queryVector.length) return [];
  const scored: Array<{ chunkId: string; score: number }> = [];
  for (let i = 0; i < index.ids.length; i++) {
    const start = i * index.dim;
    const vec = index.matrix.subarray(start, start + index.dim);
    scored.push({ chunkId: index.ids[i]!, score: dot(queryVector, vec) });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}
