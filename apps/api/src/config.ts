import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import dotenv from 'dotenv';
import { z } from 'zod';

/** Walk up until we find the workspace root package.json. */
function findRepoRoot(): string {
  let dir = path.dirname(new URL(import.meta.url).pathname);
  for (let i = 0; i < 8; i++) {
    const candidate = path.join(dir, 'package.json');
    if (fs.existsSync(candidate)) {
      const pkg = JSON.parse(fs.readFileSync(candidate, 'utf8')) as { workspaces?: unknown };
      if (pkg.workspaces) return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

export const REPO_ROOT = findRepoRoot();

// One .env at the repo root so the api and the web app read the same file.
const envPath = process.env.MARGINALIA_ENV_FILE ?? path.join(REPO_ROOT, '.env');
if (fs.existsSync(envPath)) dotenv.config({ path: envPath });

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3001),
  WEB_ORIGIN: z.string().default('http://localhost:3000'),
  DATA_DIR: z.string().default('./data'),
  MAX_UPLOAD_MB: z.coerce.number().positive().default(25),
  SESSION_SECRET: z.string().optional().default(''),
  SESSION_TTL_DAYS: z.coerce.number().positive().default(30),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

  AI_CHAT_PROVIDER: z.enum(['auto', 'anthropic', 'openai', 'extractive']).default('auto'),
  AI_CHAT_MODEL: z.string().optional().default(''),
  ANTHROPIC_API_KEY: z.string().optional().default(''),
  OPENAI_API_KEY: z.string().optional().default(''),
  OPENAI_BASE_URL: z.string().optional().default(''),
  AI_TEMPERATURE: z.coerce.number().min(0).max(2).default(0),

  AI_EMBEDDING_PROVIDER: z.enum(['auto', 'local', 'openai', 'mock']).default('local'),
  AI_EMBEDDING_MODEL: z.string().optional().default(''),
  LOCAL_EMBEDDING_MODEL: z.string().default('Xenova/all-MiniLM-L6-v2'),

  RETRIEVAL_TOP_K: z.coerce.number().int().min(1).max(20).default(8),
  RETRIEVAL_CANDIDATES: z.coerce.number().int().min(5).max(200).default(40),
  CHUNK_TARGET_TOKENS: z.coerce.number().int().min(200).max(2000).default(850),
  CHUNK_OVERLAP_TOKENS: z.coerce.number().int().min(0).max(400).default(120),
  /** 'false' disables SSE streaming, for proxies that buffer. */
  STREAM: z.string().optional().default('true'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
  throw new Error(`Invalid environment: ${issues}`);
}
const env = parsed.data;

const dataDir = path.isAbsolute(env.DATA_DIR) ? env.DATA_DIR : path.resolve(REPO_ROOT, env.DATA_DIR);
fs.mkdirSync(dataDir, { recursive: true });

/**
 * The session secret has to survive a restart or every user gets logged out. In
 * development we generate one once and keep it beside the database; in
 * production we refuse to boot rather than quietly using a throwaway secret.
 */
function resolveSessionSecret(): string {
  if (env.SESSION_SECRET.length >= 32) return env.SESSION_SECRET;
  if (env.NODE_ENV === 'production') {
    throw new Error('SESSION_SECRET must be set to at least 32 characters in production.');
  }
  const secretFile = path.join(dataDir, '.session-secret');
  if (fs.existsSync(secretFile)) {
    const existing = fs.readFileSync(secretFile, 'utf8').trim();
    if (existing.length >= 32) return existing;
  }
  const generated = crypto.randomBytes(48).toString('base64url');
  fs.writeFileSync(secretFile, generated, { mode: 0o600 });
  return generated;
}

export type ChatProviderName = 'anthropic' | 'openai' | 'extractive';
export type EmbeddingProviderName = 'local' | 'openai' | 'mock';

const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5-5';
const DEFAULT_OPENAI_MODEL = 'gpt-6.2-sol';
const DEFAULT_OPENAI_EMBEDDING_MODEL = 'text-embedding-3-small';

function resolveChatProvider(): ChatProviderName {
  if (env.AI_CHAT_PROVIDER !== 'auto') return env.AI_CHAT_PROVIDER;
  if (env.ANTHROPIC_API_KEY) return 'anthropic';
  if (env.OPENAI_API_KEY) return 'openai';
  return 'extractive';
}

function resolveEmbeddingProvider(): EmbeddingProviderName {
  if (env.AI_EMBEDDING_PROVIDER !== 'auto') {
    if (env.AI_EMBEDDING_PROVIDER === 'openai' && !env.OPENAI_API_KEY) {
      throw new Error('AI_EMBEDDING_PROVIDER=openai requires OPENAI_API_KEY.');
    }
    return env.AI_EMBEDDING_PROVIDER;
  }
  return env.OPENAI_API_KEY ? 'openai' : 'local';
}

const chatProvider = resolveChatProvider();
const embeddingProvider = resolveEmbeddingProvider();
const openaiBaseUrl = (env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');

export const config = {
  env: env.NODE_ENV,
  isProd: env.NODE_ENV === 'production',
  port: env.PORT,
  webOrigin: env.WEB_ORIGIN,
  dataDir,
  filesDir: path.join(dataDir, 'files'),
  dbPath: process.env.MARGINALIA_DB_PATH ?? path.join(dataDir, 'marginalia.db'),
  maxUploadBytes: Math.round(env.MAX_UPLOAD_MB * 1024 * 1024),
  sessionSecret: resolveSessionSecret(),
  sessionTtlDays: env.SESSION_TTL_DAYS,
  logLevel: env.LOG_LEVEL,
  stream: env.STREAM !== 'false',

  chat: {
    provider: chatProvider,
    model:
      env.AI_CHAT_MODEL ||
      (chatProvider === 'anthropic'
        ? DEFAULT_ANTHROPIC_MODEL
        : chatProvider === 'openai'
          ? DEFAULT_OPENAI_MODEL
          : 'extractive-v1'),
    anthropicKey: env.ANTHROPIC_API_KEY,
    openaiKey: env.OPENAI_API_KEY,
    openaiBaseUrl,
    temperature: env.AI_TEMPERATURE,
  },

  embedding: {
    provider: embeddingProvider,
    model:
      env.AI_EMBEDDING_MODEL ||
      (embeddingProvider === 'openai'
        ? DEFAULT_OPENAI_EMBEDDING_MODEL
        : embeddingProvider === 'local'
          ? env.LOCAL_EMBEDDING_MODEL
          : 'mock-384'),
    localModel: env.LOCAL_EMBEDDING_MODEL,
    openaiKey: env.OPENAI_API_KEY,
    openaiBaseUrl,
  },

  retrieval: {
    topK: env.RETRIEVAL_TOP_K,
    candidates: env.RETRIEVAL_CANDIDATES,
  },

  chunking: {
    targetTokens: env.CHUNK_TARGET_TOKENS,
    overlapTokens: env.CHUNK_OVERLAP_TOKENS,
  },
} as const;

export type Config = typeof config;

fs.mkdirSync(config.filesDir, { recursive: true });
