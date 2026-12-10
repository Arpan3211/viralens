import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { requireAuth } from '../auth/middleware.ts';
import { asyncRoute, badRequest } from '../http/errors.ts';
import { rateLimit } from '../http/ratelimit.ts';
import { answerQuestion, collectAnswer } from '../answer/answer.ts';
import { config } from '../config.ts';
import { log } from '../logger.ts';

export const chatRouter = Router();

const body = z.object({
  question: z.string().trim().min(2, 'Ask a question.').max(2000),
  documentIds: z.array(z.string().min(1)).max(200).optional(),
  history: z
    .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(8000) }))
    .max(20)
    .optional(),
  stream: z.boolean().optional(),
});

/**
 * Questions are the expensive path: one embedding call plus one model call.
 * Twenty a minute per user is generous for a person and useless for a scraper.
 */
const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  key: (req) => req.user?.id ?? req.ip ?? 'anon',
});

chatRouter.post(
  '/',
  requireAuth,
  chatLimiter,
  asyncRoute(async (req, res) => {
  const parsed = body.safeParse(req.body);
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? 'Invalid question.');
  const { question, documentIds, history, stream } = parsed.data;
  const userId = req.user!.id;

  const wantsStream = stream !== false && config.stream && req.get('accept') !== 'application/json';

  if (!wantsStream) {
    const payload = await collectAnswer(db(), userId, question, { documentIds, history: history ?? [] });
    res.json({ answer: payload });
    return;
  }

  res.setHeader('content-type', 'text/event-stream; charset=utf-8');
  res.setHeader('cache-control', 'no-cache, no-transform');
  res.setHeader('connection', 'keep-alive');
  // Stops nginx and friends from buffering the whole answer before sending it.
  res.setHeader('x-accel-buffering', 'no');
  res.flushHeaders?.();

  const send = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const controller = new AbortController();
  req.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  try {
    for await (const event of answerQuestion(db(), userId, question, {
      documentIds,
      history: history ?? [],
      signal: controller.signal,
    })) {
      if (event.type === 'status') send('status', { stage: event.stage, detail: event.detail });
      else if (event.type === 'token') send('token', { text: event.text });
      else send('done', event.payload);
    }
  } catch (err) {
    const message = (err as { message?: string }).message ?? 'Something went wrong.';
    log.error('answer failed', { message, stack: (err as Error).stack });
    send('error', { code: 'answer_failed', message });
    } finally {
      res.end();
    }
  }),
);
