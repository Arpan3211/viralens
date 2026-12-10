import express, { type Express } from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import { config } from './config.ts';
import { attachUser, originGuard } from './auth/middleware.ts';
import { authRouter } from './routes/auth.ts';
import { documentsRouter } from './routes/documents.ts';
import { chatRouter } from './routes/chat.ts';
import { healthRouter } from './routes/health.ts';
import { errorHandler, notFound } from './http/errors.ts';
import { log } from './logger.ts';

export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  // One proxy hop (the Next dev server or a platform load balancer) so req.ip
  // is the client, not the proxy, for rate limiting.
  app.set('trust proxy', 1);

  app.use(
    cors({
      origin: [config.webOrigin, `http://localhost:${config.port}`, `http://127.0.0.1:${config.port}`],
      credentials: true,
    }),
  );
  app.use(cookieParser());
  app.use(express.json({ limit: '1mb' }));
  app.use(attachUser);
  app.use(originGuard);

  app.use((req, _res, next) => {
    const started = Date.now();
    _res.on('finish', () => {
      if (req.path.startsWith('/api/health')) return;
      log.info('request', { method: req.method, path: req.path, status: _res.statusCode, ms: Date.now() - started });
    });
    next();
  });

  app.use('/api/health', healthRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/documents', documentsRouter);
  app.use('/api/chat', chatRouter);

  app.use('/api', (_req, _res, next) => next(notFound('No such endpoint.')));
  app.use(errorHandler);
  return app;
}
