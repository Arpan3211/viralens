import { config } from '../config.ts';
import { log } from '../logger.ts';
import { HttpError } from '../http/errors.ts';
import { SYSTEM_PROMPT, buildUserPrompt, NO_PASSAGES_PROMPT, type PromptSource } from './prompts.ts';
import { extractiveAnswer } from './extractive.ts';

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface AnswerRequest {
  question: string;
  sources: PromptSource[];
  history: ChatTurn[];
}

export interface ChatProvider {
  readonly name: string;
  readonly model: string;
  /** Yields answer text as it is produced. */
  stream(req: AnswerRequest, signal?: AbortSignal): AsyncGenerator<string, void, unknown>;
}

const MAX_HISTORY_TURNS = 4;
const MAX_HISTORY_CHARS = 1200;
const MAX_ANSWER_TOKENS = 1200;

function trimHistory(history: ChatTurn[]): ChatTurn[] {
  return history
    .slice(-MAX_HISTORY_TURNS * 2)
    .map((turn) => ({ ...turn, content: turn.content.slice(0, MAX_HISTORY_CHARS) }));
}

function upstreamError(provider: string, status: number, body: string): HttpError {
  log.error('model provider error', { provider, status, body: body.slice(0, 600) });
  const message =
    status === 401 || status === 403
      ? 'The model provider rejected the API key. Check the key in .env and restart.'
      : status === 429
        ? 'The model provider is rate limiting this key. Try again in a moment.'
        : 'The model provider did not answer. Try again.';
  return new HttpError(502, 'upstream_error', message);
}

/** Splits an SSE body into `data:` payloads, buffering partial frames. */
async function* sseData(response: Response): AsyncGenerator<string, void, unknown> {
  const body = response.body;
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index = buffer.indexOf('\n\n');
    while (index !== -1) {
      const frame = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      for (const line of frame.split('\n')) {
        if (line.startsWith('data:')) yield line.slice(5).trim();
      }
      index = buffer.indexOf('\n\n');
    }
  }
}

class AnthropicProvider implements ChatProvider {
  readonly name = 'anthropic';
  constructor(
    readonly model: string,
    private apiKey: string,
  ) {}

  async *stream(req: AnswerRequest, signal?: AbortSignal): AsyncGenerator<string, void, unknown> {
    const messages = [
      ...trimHistory(req.history).map((t) => ({ role: t.role, content: t.content })),
      {
        role: 'user' as const,
        content: req.sources.length ? buildUserPrompt(req.question, req.sources) : NO_PASSAGES_PROMPT + req.question,
      },
    ];
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: MAX_ANSWER_TOKENS,
        temperature: config.chat.temperature,
        system: SYSTEM_PROMPT,
        messages,
        stream: true,
      }),
      signal,
    });
    if (!res.ok) throw upstreamError(this.name, res.status, await res.text());
    for await (const data of sseData(res)) {
      if (data === '[DONE]') return;
      let event: { type?: string; delta?: { type?: string; text?: string } };
      try {
        event = JSON.parse(data) as typeof event;
      } catch {
        continue;
      }
      if (event.type === 'content_block_delta' && event.delta?.text) yield event.delta.text;
      else if (event.type === 'error') throw new HttpError(502, 'upstream_error', 'The model stopped mid-answer.');
    }
  }
}

class OpenAIProvider implements ChatProvider {
  readonly name = 'openai';
  constructor(
    readonly model: string,
    private apiKey: string,
    private baseUrl: string,
  ) {}

  async *stream(req: AnswerRequest, signal?: AbortSignal): AsyncGenerator<string, void, unknown> {
    const messages = [
      { role: 'system' as const, content: SYSTEM_PROMPT },
      ...trimHistory(req.history),
      {
        role: 'user' as const,
        content: req.sources.length ? buildUserPrompt(req.question, req.sources) : NO_PASSAGES_PROMPT + req.question,
      },
    ];
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({
        model: this.model,
        messages,
        temperature: config.chat.temperature,
        max_tokens: MAX_ANSWER_TOKENS,
        stream: true,
      }),
      signal,
    });
    if (!res.ok) throw upstreamError(this.name, res.status, await res.text());
    for await (const data of sseData(res)) {
      if (data === '[DONE]') return;
      try {
        const event = JSON.parse(data) as { choices?: Array<{ delta?: { content?: string } }> };
        const text = event.choices?.[0]?.delta?.content;
        if (text) yield text;
      } catch {
        // A malformed keep-alive frame is not worth failing an answer over.
      }
    }
  }
}

class ExtractiveProvider implements ChatProvider {
  readonly name = 'extractive';
  readonly model = 'extractive-v1';

  async *stream(req: AnswerRequest): AsyncGenerator<string, void, unknown> {
    for (const piece of extractiveAnswer(req.question, req.sources)) yield piece;
  }
}

let cached: ChatProvider | null = null;

export function getChatProvider(): ChatProvider {
  if (cached) return cached;
  switch (config.chat.provider) {
    case 'anthropic':
      if (!config.chat.anthropicKey) throw new Error('ANTHROPIC_API_KEY is not set.');
      cached = new AnthropicProvider(config.chat.model, config.chat.anthropicKey);
      break;
    case 'openai':
      if (!config.chat.openaiKey) throw new Error('OPENAI_API_KEY is not set.');
      cached = new OpenAIProvider(config.chat.model, config.chat.openaiKey, config.chat.openaiBaseUrl);
      break;
    default:
      cached = new ExtractiveProvider();
  }
  log.info('chat provider', { provider: cached.name, model: cached.model });
  return cached;
}

export function setChatProviderForTests(provider: ChatProvider): void {
  cached = provider;
}
