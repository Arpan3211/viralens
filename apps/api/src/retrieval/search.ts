import type { DB } from '../db/index.ts';
import { getChunksByIds, ftsSearch, type ChunkRow } from '../db/repos/chunks.ts';
import { getEmbeddings } from '../ai/embeddings.ts';
import { vectorSearch } from './vector.ts';
import { log } from '../logger.ts';
import { contentWords } from '../ai/extractive.ts';

const STOP = new Set(
  `the a an and or of to in for on at by is are was were be been being with as it its this that these those from
   what which who whom how why when where do does did can could should would will shall may might must i you we they
   he she not no if then than there their our your my about into over under more most other some any tell me give
   please does did`
    .split(/\s+/)
    .filter(Boolean),
);

export interface Retrieved extends ChunkRow {
  score: number;
  ftsRank: number | null;
  vectorRank: number | null;
}

/**
 * FTS5 gets a bag of quoted terms, not the user's raw string: raw input can
 * contain `"`, `*`, `NEAR(` and friends, which either throws or changes meaning.
 * OR rather than AND, because a question rarely shares every word with the
 * passage that answers it.
 */
export function toMatchQuery(question: string): string {
  const terms = [...new Set(contentWords(question))].filter((t) => !STOP.has(t)).slice(0, 24);
  if (!terms.length) return '';
  return terms.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ');
}

const RRF_K = 60;

/**
 * Reciprocal rank fusion of two independent retrievers. BM25 is precise about
 * rare words and exact numbers ("25%", "Schedule B"); the vector side covers the
 * case where the question and the document use different words for the same
 * thing. Fusing ranks rather than scores means neither retriever's scale has to
 * be calibrated against the other.
 */
export async function retrieve(
  database: DB,
  userId: string,
  question: string,
  options: { topK: number; candidates: number; documentIds?: string[] },
): Promise<Retrieved[]> {
  const match = toMatchQuery(question);
  const lexical = match ? ftsSearch(database, userId, match, options.candidates) : [];

  let semantic: Array<{ chunkId: string; score: number }> = [];
  try {
    const [queryVector] = await getEmbeddings().embed([question]);
    if (queryVector) semantic = vectorSearch(database, userId, queryVector, options.candidates);
  } catch (err) {
    // Retrieval degrades to lexical rather than failing the question.
    log.warn('vector search unavailable, using lexical only', { message: (err as Error).message });
  }

  const fused = new Map<string, { score: number; ftsRank: number | null; vectorRank: number | null }>();
  lexical.forEach((hit, index) => {
    fused.set(hit.chunk_id, { score: 1 / (RRF_K + index + 1), ftsRank: index + 1, vectorRank: null });
  });
  semantic.forEach((hit, index) => {
    const existing = fused.get(hit.chunkId);
    const add = 1 / (RRF_K + index + 1);
    if (existing) {
      existing.score += add;
      existing.vectorRank = index + 1;
    } else {
      fused.set(hit.chunkId, { score: add, ftsRank: null, vectorRank: index + 1 });
    }
  });

  const ranked = [...fused.entries()].sort((a, b) => b[1].score - a[1].score);
  const wanted = ranked.slice(0, Math.max(options.topK * 2, options.topK));
  const rows = getChunksByIds(
    database,
    userId,
    wanted.map(([id]) => id),
  );
  const byId = new Map(rows.map((r) => [r.id, r]));

  const results: Retrieved[] = [];
  for (const [id, meta] of wanted) {
    const row = byId.get(id);
    if (!row) continue;
    if (options.documentIds?.length && !options.documentIds.includes(row.document_id)) continue;
    results.push({ ...row, ...meta });
    if (results.length >= options.topK) break;
  }
  return results;
}
