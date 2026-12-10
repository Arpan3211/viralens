import crypto from 'node:crypto';
import { config } from '../config.ts';
import { log } from '../logger.ts';

export interface EmbeddingProvider {
  readonly name: string;
  readonly model: string;
  readonly dim: number;
  embed(texts: string[]): Promise<Float32Array[]>;
}

export function normalise(vec: Float32Array): Float32Array {
  let sum = 0;
  for (let i = 0; i < vec.length; i++) sum += vec[i] * vec[i];
  const norm = Math.sqrt(sum) || 1;
  for (let i = 0; i < vec.length; i++) vec[i] /= norm;
  return vec;
}

export function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) sum += a[i] * b[i];
  return sum;
}

/**
 * Local MiniLM. Embeddings never leave the machine, which means the document
 * text is only sent to a model provider when someone asks a question, and only
 * as the handful of passages that question retrieved.
 */
class LocalEmbeddings implements EmbeddingProvider {
  readonly name = 'local';
  readonly model: string;
  readonly dim = 384;
  private pipe: Promise<(input: string[], opts: Record<string, unknown>) => Promise<{ tolist(): number[][] }>> | null =
    null;

  constructor(model: string) {
    this.model = model;
  }

  private load() {
    if (!this.pipe) {
      this.pipe = (async () => {
        const { pipeline, env } = await import('@huggingface/transformers');
        // Cache the model inside the data dir so a restart does not re-download.
        env.cacheDir = `${config.dataDir}/.models`;
        env.allowLocalModels = true;
        const started = Date.now();
        const extractor = await pipeline('feature-extraction', this.model, { dtype: 'q8' });
        log.info('local embedding model loaded', { model: this.model, ms: Date.now() - started });
        return extractor as unknown as (input: string[], opts: Record<string, unknown>) => Promise<{ tolist(): number[][] }>;
      })();
    }
    return this.pipe;
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    if (!texts.length) return [];
    const extractor = await this.load();
    const out: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += 16) {
      const batch = texts.slice(i, i + 16).map((t) => t.slice(0, 8000));
      const result = await extractor(batch, { pooling: 'mean', normalize: true });
      for (const row of result.tolist()) out.push(Float32Array.from(row));
    }
    return out;
  }
}

class OpenAIEmbeddings implements EmbeddingProvider {
  readonly name = 'openai';
  readonly model: string;
  readonly dim = 1536;

  constructor(model: string, private apiKey: string, private baseUrl: string) {
    this.model = model;
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    if (!texts.length) return [];
    const out: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += 64) {
      const batch = texts.slice(i, i + 64).map((t) => t.slice(0, 8000));
      const res = await fetch(`${this.baseUrl}/embeddings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify({ model: this.model, input: batch, encoding_format: 'float' }),
      });
      if (!res.ok) {
        const body = await res.text();
        throw new Error(`Embedding request failed (${res.status}): ${body.slice(0, 300)}`);
      }
      const json = (await res.json()) as { data: Array<{ embedding: number[] }> };
      for (const item of json.data) out.push(normalise(Float32Array.from(item.embedding)));
    }
    return out;
  }
}

/**
 * Deterministic bag-of-hashed-tokens. No model, no network, no quality: it
 * exists so the test suite can exercise retrieval and the app can boot without
 * downloading anything.
 */
export class MockEmbeddings implements EmbeddingProvider {
  readonly name = 'mock';
  readonly model = 'mock-384';
  readonly dim = 384;

  async embed(texts: string[]): Promise<Float32Array[]> {
    return texts.map((text) => {
      const vec = new Float32Array(this.dim);
      for (const token of text.toLowerCase().match(/[a-z0-9]{2,}/g) ?? []) {
        const hash = crypto.createHash('sha1').update(token).digest();
        const index = hash.readUInt32BE(0) % this.dim;
        vec[index] += 1;
      }
      return normalise(vec);
    });
  }
}

let cached: EmbeddingProvider | null = null;

export function getEmbeddings(): EmbeddingProvider {
  if (cached) return cached;
  switch (config.embedding.provider) {
    case 'openai':
      cached = new OpenAIEmbeddings(config.embedding.model, config.embedding.openaiKey, config.embedding.openaiBaseUrl);
      break;
    case 'mock':
      cached = new MockEmbeddings();
      break;
    default:
      cached = new LocalEmbeddings(config.embedding.model);
  }
  log.info('embedding provider', { provider: cached.name, model: cached.model });
  return cached;
}

export function setEmbeddingsForTests(provider: EmbeddingProvider): void {
  cached = provider;
}
