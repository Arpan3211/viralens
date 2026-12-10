import { Router } from 'express';
import { config } from '../config.ts';
import { db } from '../db/index.ts';

export const healthRouter = Router();

healthRouter.get('/', (_req, res) => {
  const documents = (db().prepare('SELECT COUNT(*) AS n FROM documents WHERE deleted_at IS NULL').get() as { n: number }).n;
  const chunks = (db().prepare('SELECT COUNT(*) AS n FROM chunks').get() as { n: number }).n;
  res.json({
    ok: true,
    version: '1.0.0',
    chat: { provider: config.chat.provider, model: config.chat.model },
    embedding: { provider: config.embedding.provider, model: config.embedding.model },
    counts: { documents, chunks },
  });
});
