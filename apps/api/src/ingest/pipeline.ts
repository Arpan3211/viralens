import type { DB } from '../db/index.ts';
import { readPdfLayout, pagePlainText, type Page } from './pdf.ts';
import { buildBlocks } from './blocks.ts';
import { chunkBlocks, embedInput } from './chunker.ts';
import { scanForInjection } from './scanner.ts';
import { insertChunks, deleteChunksForVersion, type ChunkInsert } from '../db/repos/chunks.ts';
import { savePageText, setVersionStatus, type VersionRow } from '../db/repos/documents.ts';
import { getEmbeddings } from '../ai/embeddings.ts';
import { invalidateVectorCache } from '../retrieval/vector.ts';
import { removeFile } from '../storage.ts';
import { config } from '../config.ts';
import { log } from '../logger.ts';

export interface IngestInput {
  db: DB;
  userId: string;
  documentId: string;
  versionId: string;
  bytes: Buffer;
  filename: string;
  mime: string;
}

const PDF_MAGIC = Buffer.from('%PDF-');

function looksLikePdf(bytes: Buffer, filename: string, mime: string): boolean {
  if (bytes.subarray(0, 5).equals(PDF_MAGIC)) return true;
  return mime === 'application/pdf' || /\.pdf$/i.test(filename);
}

function textPages(bytes: Buffer): Page[] {
  const text = bytes.toString('utf8').replace(/\r\n/g, '\n');
  return text.split(/\f|\n{4,}/).map((chunk, index) => ({
    number: index + 1,
    width: 612,
    height: 792,
    lines: chunk
      .split('\n')
      .map((line, lineIndex) => ({
        y: 800 - lineIndex * 12,
        size: 11,
        bold: false,
        cells: line.trim() ? [{ text: line.trim(), x0: 0, x1: line.trim().length * 6 }] : [],
      }))
      .filter((l) => l.cells.length > 0),
  }));
}

/**
 * Upload -> searchable chunks. Runs off the request so a 60-page PDF does not
 * hold the connection open; the version's status is the progress channel.
 *
 * Failure is explicit and per-version: a scanned PDF with no text layer becomes
 * a `failed` version with a message a person can act on, never a silently empty
 * document that answers "I couldn't find that" forever.
 */
export async function ingestVersion(input: IngestInput): Promise<void> {
  const { db, userId, versionId } = input;
  const started = Date.now();
  setVersionStatus(db, userId, versionId, 'processing');

  try {
    let pages: Page[];
    let pageCount: number;
    if (looksLikePdf(input.bytes, input.filename, input.mime)) {
      const layout = await readPdfLayout(input.bytes);
      pages = layout.pages;
      pageCount = layout.pageCount;
    } else {
      pages = textPages(input.bytes);
      pageCount = pages.length;
    }

    savePageText(db, versionId, pages.map((p) => ({ page: p.number, text: pagePlainText(p) })));

    const blocks = buildBlocks(pages);
    const drafts = chunkBlocks(blocks, {
      targetTokens: config.chunking.targetTokens,
      overlapTokens: config.chunking.overlapTokens,
    });

    const readable = drafts.filter((d) => d.content.replace(/\s/g, '').length > 20);
    if (!readable.length) {
      setVersionStatus(db, userId, versionId, 'failed', {
        error:
          'No text could be extracted. This is usually a scanned PDF, which needs OCR, and OCR is not built here.',
        pageCount,
      });
      return;
    }

    const embeddings = getEmbeddings();
    const vectors: Float32Array[] = [];
    for (let i = 0; i < readable.length; i += 16) {
      const batch = readable.slice(i, i + 16);
      const inputs = batch.map((d) => embedInput(input.filename, d.section, d.content));
      const result = await embeddings.embed(inputs);
      vectors.push(...result);
    }

    const rows: ChunkInsert[] = readable.map((draft, index) => ({
      ordinal: index,
      pageFrom: draft.pageFrom,
      pageTo: draft.pageTo,
      section: draft.section,
      kind: draft.kind,
      content: draft.content,
      embedInput: embedInput(input.filename, draft.section, draft.content),
      tokenEstimate: draft.tokenEstimate,
      flags: scanForInjection(draft.content),
      vector: vectors[index] ?? null,
    }));

    // Replace rather than append: a retry of the same version must not double
    // its chunks, or every passage would appear twice in a citation.
    deleteChunksForVersion(db, userId, versionId);
    insertChunks(db, userId, input.documentId, versionId, rows, embeddings.model);

    const flags = [...new Set(rows.flatMap((r) => r.flags))];
    setVersionStatus(db, userId, versionId, 'ready', {
      pageCount,
      chunkCount: rows.length,
      injectionFlags: flags,
      error: null,
    });
    invalidateVectorCache(userId);
    log.info('ingest complete', { versionId, pages: pageCount, chunks: rows.length, ms: Date.now() - started });
  } catch (err) {
    const message = (err as Error).message ?? 'Unknown ingestion error.';
    log.error('ingest failed', { versionId, message });
    setVersionStatus(db, userId, versionId, 'failed', { error: message.slice(0, 400) });
  }
}

/**
 * Destroys a version's searchable content and its bytes, leaving only the
 * metadata row that says the version existed.
 */
export function purgeVersionContent(
  db: DB,
  userId: string,
  versions: VersionRow[],
): { chunks: number; files: number } {
  let chunks = 0;
  let files = 0;
  for (const version of versions) {
    chunks += deleteChunksForVersion(db, userId, version.id);
    db.prepare('DELETE FROM document_pages WHERE version_id = ?').run(version.id);
    if (removeFile(version.storage_path)) files++;
    // The metadata row stays, but it must stop claiming content it no longer
    // has: a version row saying "3 chunks" with zero chunks behind it is the
    // kind of quiet inconsistency that later becomes a stale-answer bug.
    db.prepare(
      'UPDATE document_versions SET storage_path = NULL, chunk_count = 0 WHERE id = ? AND user_id = ?',
    ).run(version.id, userId);
  }
  invalidateVectorCache(userId);
  return { chunks, files };
}
