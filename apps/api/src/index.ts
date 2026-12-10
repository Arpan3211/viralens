import { createApp } from './app.ts';
import { config } from './config.ts';
import { db } from './db/index.ts';
import { getChatProvider } from './ai/chat.ts';
import { getEmbeddings } from './ai/embeddings.ts';
import { log } from './logger.ts';

const app = createApp();

const server = app.listen(config.port, () => {
  log.info('api listening', {
    port: config.port,
    env: config.env,
    chat: `${config.chat.provider}:${config.chat.model}`,
    embeddings: `${config.embedding.provider}:${config.embedding.model}`,
  });
  if (config.chat.provider === 'extractive') {
    log.warn('no model key configured: answers are extractive quotes of the best passages. Set ANTHROPIC_API_KEY or OPENAI_API_KEY in .env for generated answers.');
  }
  // Touch both providers once so a broken key or a missing model shows up in
  // the log at boot rather than on someone's first question.
  try {
    getChatProvider();
    getEmbeddings();
  } catch (err) {
    log.error('provider setup failed', { message: (err as Error).message });
  }
});

function shutdown(signal: string) {
  log.info('shutting down', { signal });
  server.close(() => {
    db().close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
