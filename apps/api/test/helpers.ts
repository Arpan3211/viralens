import fs from 'node:fs';
import path from 'node:path';
import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '../src/app.ts';
import { setChatProviderForTests, type AnswerRequest, type ChatProvider } from '../src/ai/chat.ts';
import { ingestQueue } from '../src/ingest/queue.ts';
import type { PromptSource } from '../src/ai/prompts.ts';

export const FIXTURES = path.join(import.meta.dirname, '../eval/fixtures');
export const app: Express = createApp();

export function fixture(name: string): Buffer {
  return fs.readFileSync(path.join(FIXTURES, name));
}

export async function signup(email = `u${Date.now()}${Math.random().toString(36).slice(2, 6)}@example.com`) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/signup').send({ email, password: 'correct horse battery' });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { agent, email, userId: res.body.user.id as string };
}

export async function upload(
  agent: ReturnType<typeof request.agent>,
  file: string,
  options: { mode?: 'replace' | 'keep'; filename?: string } = {},
) {
  const req = agent.post('/api/documents').attach('file', fixture(file), options.filename ?? file);
  if (options.mode) req.field('mode', options.mode);
  const res = await req;
  return res;
}

export async function uploadAndIngest(
  agent: ReturnType<typeof request.agent>,
  file: string,
  options: { mode?: 'replace' | 'keep'; filename?: string } = {},
) {
  const res = await upload(agent, file, options);
  if (res.status !== 201) throw new Error(`upload failed: ${res.status} ${JSON.stringify(res.body)}`);
  await ingestQueue.drain();
  const id = res.body.document.id as string;
  const detail = await agent.get(`/api/documents/${id}`);
  return detail.body.document as {
    id: string;
    title: string;
    status: string;
    chunkCount: number;
    currentVersion: number;
    injectionFlags: string[];
    versions: Array<{ id: string; versionNo: number; status: string }>;
  };
}

/**
 * An oracle, not a model: it looks for a sentence containing a needle in the
 * passages it was given and answers with that sentence plus its marker. That
 * makes every test assert on the pipeline around the model (retrieval,
 * attribution, validation, refusal) with none of the model's variance.
 */
export function oracleProvider(needle: string | ((sources: PromptSource[]) => string | null)): ChatProvider {
  return {
    name: 'oracle',
    model: 'oracle-v1',
    async *stream(req: AnswerRequest) {
      if (typeof needle === 'function') {
        const text = needle(req.sources);
        yield text ?? 'NOT_IN_LIBRARY';
        return;
      }
      const lowered = needle.toLowerCase();
      for (const source of req.sources) {
        for (const sentence of source.content.split(/(?<=[.!?])\s+(?=\S)|\n+/)) {
          if (sentence.toLowerCase().includes(lowered)) {
            yield `${sentence.replace(/\s+/g, ' ').trim()} [${source.marker}]`;
            return;
          }
        }
      }
      yield 'NOT_IN_LIBRARY';
    },
  };
}

export function useProvider(provider: ChatProvider) {
  setChatProviderForTests(provider);
}

export async function ask(
  agent: ReturnType<typeof request.agent>,
  question: string,
  body: Record<string, unknown> = {},
) {
  const res = await agent.post('/api/chat').set('accept', 'application/json').send({ question, ...body });
  if (res.status !== 200) throw new Error(`ask failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.answer as {
    answer: string;
    refused: boolean;
    refusalReason: string | null;
    citations: Array<{ marker: number; documentTitle: string; versionNo: number; page: number; quote: string; support: string }>;
    sources: Array<{ marker: number; documentTitle: string; page: number }>;
    grounding: { ratio: number; verdict: string };
  };
}
