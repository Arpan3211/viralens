import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['./test/global-setup.ts'],
    // One database, one process: these tests assert on row counts and files on
    // disk, so running them in parallel against a shared SQLite file would
    // produce failures that have nothing to do with the code.
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
    testTimeout: 60_000,
    hookTimeout: 60_000,
    env: {
      NODE_ENV: 'test',
      DATA_DIR: './data/test',
      AI_CHAT_PROVIDER: 'extractive',
      AI_EMBEDDING_PROVIDER: 'mock',
      LOG_LEVEL: 'error',
    },
  },
});
