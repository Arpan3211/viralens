import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { requireAuth } from '../auth/middleware.ts';
import { badRequest, conflict, HttpError, notFound, tooLarge } from '../http/errors.ts';
import { config } from '../config.ts';
import {
  addVersion,
  createDocument,
  deleteDocumentRow,
  findActiveDocumentByKey,
  findDocument,
  getDocumentDetail,
  getPageText,
  getVersion,
  listDocuments,
  markSuperseded,
  normaliseFilenameKey,
  setVersionStoragePath,
  listVersions,
} from '../db/repos/documents.ts';
import { sampleChunks, countChunksForVersion } from '../db/repos/chunks.ts';
import { ingestQueue } from '../ingest/queue.ts';
import { ingestVersion, purgeVersionContent } from '../ingest/pipeline.ts';
import { invalidateVectorCache } from '../retrieval/vector.ts';
import { removeFile, writeUpload } from '../storage.ts';
import { newId, nowIso, sha256 } from '../util/ids.ts';
import { log } from '../logger.ts';

export const documentsRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadBytes, files: 1 },
});

const ALLOWED = /\.(pdf|txt|md)$/i;

documentsRouter.use(requireAuth);

documentsRouter.get('/', (req, res) => {
  res.json({ documents: listDocuments(db(), req.user!.id) });
});

documentsRouter.get('/:id', (req, res) => {
  const detail = getDocumentDetail(db(), req.user!.id, req.params.id!);
  if (!detail) throw notFound('That document is not in your library.');
  res.json({ document: detail });
});

documentsRouter.get('/:id/chunks', (req, res) => {
  const userId = req.user!.id;
  const detail = getDocumentDetail(db(), userId, req.params.id!);
  if (!detail) throw notFound('That document is not in your library.');
  const version = listVersions(db(), userId, detail.id)[0];
  if (!version) throw notFound('That document has no versions.');
  const chunks = sampleChunks(db(), userId, version.id, 6);
  res.json({
    chunks: chunks.map((c) => ({
      id: c.id,
      ordinal: c.ordinal,
      page: c.page_from,
      pageTo: c.page_to,
      kind: c.kind,
      section: c.section,
      tokens: c.token_estimate,
      flags: c.flags ? (JSON.parse(c.flags) as string[]) : [],
      content: c.content,
    })),
  });
});

documentsRouter.get('/:id/versions/:versionId/pages', (req, res) => {
  const parsed = z
    .object({ from: z.coerce.number().int().min(1).default(1), to: z.coerce.number().int().min(1).default(1) })
    .safeParse(req.query);
  if (!parsed.success) throw badRequest('Invalid page range.');
  const { from, to } = parsed.data;
  if (to - from > 4) throw badRequest('Request at most 5 pages at a time.');
  const pages = getPageText(
    db(),
    req.user!.id,
    req.params.versionId!,
    Array.from({ length: to - from + 1 }, (_, i) => from + i),
  );
  if (!pages.length) throw notFound('Those pages are not available.');
  res.json({ pages });
});

/**
 * Upload. Two behaviours worth naming:
 *  - a filename that collides with an existing document is a 409, never a
 *    silent merge, and the client re-sends with mode=replace or mode=keep;
 *  - replace writes the new version, then destroys the old version's chunks,
 *    vectors, page text and bytes in the same request, so there is no window
 *    where a question could be answered from the superseded text.
 */
documentsRouter.post('/', upload.single('file'), (req, res) => {
  const userId = req.user!.id;
  const file = req.file;
  if (!file) throw badRequest('Attach a file.');
  if (!ALLOWED.test(file.originalname)) {
    throw new HttpError(415, 'unsupported_type', 'Upload a PDF, .txt or .md file.');
  }
  if (file.size === 0) throw badRequest('That file is empty.');
  if (file.size > config.maxUploadBytes) throw tooLarge('That file is larger than the upload limit.');

  const mode = (req.body?.mode as string | undefined) ?? 'ask';
  const key = normaliseFilenameKey(file.originalname);
  const title = file.originalname.replace(/\.[a-z0-9]{1,5}$/i, '').slice(0, 160) || 'Untitled';
  const existing = findActiveDocumentByKey(db(), userId, key);

  if (existing && mode === 'ask') {
    const versions = listVersions(db(), userId, existing.id);
    throw conflict(`You already have a document called "${existing.title}".`, {
      code: 'filename_exists',
      document: { id: existing.id, title: existing.title, currentVersion: versions[0]?.versionNo ?? 1 },
      options: ['replace', 'keep'],
    });
  }

  const sha = sha256(file.buffer);
  const mime = file.mimetype || 'application/pdf';

  const result = db().transaction(() => {
    let documentId: string;
    if (existing && mode === 'replace') {
      documentId = existing.id;
    } else {
      let finalKey = key;
      if (existing) {
        let n = 2;
        while (findActiveDocumentByKey(db(), userId, `${key}-${n}`)) n++;
        finalKey = `${key}-${n}`;
      }
      documentId = createDocument(db(), userId, title, finalKey).id;
    }
    const version = addVersion(db(), {
      documentId,
      userId,
      filename: file.originalname,
      mime,
      byteSize: file.size,
      sha256: sha,
      storagePath: null,
    });
    return { documentId, version };
  })();

  const storagePath = writeUpload(userId, result.version.id, (file.originalname.match(/\.[a-z0-9]+$/i)?.[0] ?? '.pdf').toLowerCase(), file.buffer);
  setVersionStoragePath(db(), userId, result.version.id, storagePath);

  if (existing && mode === 'replace') {
    const stale = markSuperseded(db(), userId, result.documentId, result.version.id);
    const purged = purgeVersionContent(db(), userId, stale);
    log.info('document superseded', {
      documentId: result.documentId,
      newVersion: result.version.version_no,
      purgedVersions: stale.length,
      purgedChunks: purged.chunks,
    });
  }

  ingestQueue.enqueue(`ingest:${result.version.id}`, () =>
    ingestVersion({
      db: db(),
      userId,
      documentId: result.documentId,
      versionId: result.version.id,
      bytes: file.buffer,
      filename: file.originalname,
      mime,
    }),
  );

  const detail = getDocumentDetail(db(), userId, result.documentId);
  res.status(201).json({ document: detail });
});

documentsRouter.delete('/:id', (req, res) => {
  const userId = req.user!.id;
  const documentId = req.params.id!;
  const doc = findDocument(db(), userId, documentId);
  if (!doc) throw notFound('That document is not in your library.');

  const versions = listVersions(db(), userId, documentId);
  const versionRows = versions
    .map((v) => getVersion(db(), userId, v.id))
    .filter((v): v is NonNullable<typeof v> => Boolean(v));

  const result = db().transaction(() => {
    const purged = purgeVersionContent(db(), userId, versionRows);
    // Belt and braces: if any chunk somehow survived without a version row to
    // walk, remove it by document id too.
    const leftover = db().prepare('SELECT id FROM chunks WHERE document_id = ? AND user_id = ?').all(documentId, userId) as Array<{ id: string }>;
    const delFts = db().prepare('DELETE FROM chunks_fts WHERE chunk_id = ?');
    for (const row of leftover) delFts.run(row.id);
    db().prepare('DELETE FROM chunks WHERE document_id = ? AND user_id = ?').run(documentId, userId);
    db().prepare('DELETE FROM document_pages WHERE version_id IN (SELECT id FROM document_versions WHERE document_id = ? AND user_id = ?)').run(documentId, userId);
    deleteDocumentRow(db(), userId, documentId);
    return purged;
  })();

  invalidateVectorCache(userId);
  db()
    .prepare('INSERT INTO audit_log (id, user_id, action, subject, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(newId('aud'), userId, 'document.delete', null, JSON.stringify({ chunks: result.chunks, files: result.files }), nowIso());

  res.json({ ok: true, deleted: { chunks: result.chunks, files: result.files } });
});
