import type { DB } from '../db/index.ts';
import type { AnswerPayload, Citation, RefusalReason, SourcePassage } from '@marginalia/shared';
import { config } from '../config.ts';
import { retrieve, type Retrieved } from '../retrieval/search.ts';
import { getChatProvider, type ChatTurn } from '../ai/chat.ts';
import type { PromptSource } from '../ai/prompts.ts';
import { attributeCitations, groundingReport, isRefusal } from './citations.ts';
import { newId, nowIso } from '../util/ids.ts';
import { log } from '../logger.ts';

export type AnswerEvent =
  | { type: 'status'; stage: 'searching' | 'reading' | 'writing'; detail: string }
  | { type: 'token'; text: string }
  | { type: 'done'; payload: AnswerPayload };

export interface AnswerOptions {
  documentIds?: string[];
  history: ChatTurn[];
  signal?: AbortSignal;
}

export const REFUSAL_TEXT = "I couldn't find that in your documents.";

function toPromptSources(hits: Retrieved[]): PromptSource[] {
  return hits.map((hit, index) => ({
    marker: index + 1,
    chunkId: hit.id,
    documentId: hit.document_id,
    versionId: hit.version_id,
    title: hit.document_title,
    versionNo: hit.version_no,
    page: hit.page_from,
    pageTo: hit.page_to,
    kind: hit.kind,
    content: hit.content,
  }));
}

function toSourcePassages(sources: PromptSource[]): SourcePassage[] {
  return sources.map((s) => ({
    marker: s.marker,
    chunkId: s.chunkId ?? '',
    documentId: s.documentId ?? '',
    versionId: s.versionId ?? '',
    documentTitle: s.title,
    versionNo: s.versionNo,
    page: s.page,
    pageTo: s.pageTo,
    kind: s.kind,
    score: 0,
    preview: s.content.replace(/\s+/g, ' ').slice(0, 320),
  }));
}

/**
 * The refusal sentinel arrives token by token, so the opening tokens are held
 * back until it is clear the model is answering rather than declining. Without
 * this the UI flashes "NOT_IN_LIBRARY" before replacing it.
 */
function refusalFilter() {
  let pending = '';
  let released = false;
  return (token: string): string | null => {
    if (released) return token;
    pending += token;
    const upper = pending.trim().toUpperCase();
    if (upper.length === 0) return null;
    if (upper.startsWith('NOT_IN_LIBRARY')) return null;
    if (upper.length <= 20 && 'NOT_IN_LIBRARY'.startsWith(upper)) return null;
    released = true;
    const out = pending;
    pending = '';
    return out;
  };
}

function persist(
  db: DB,
  userId: string,
  payload: AnswerPayload,
  retrieved: PromptSource[],
  provider: string,
  model: string,
) {
  db.prepare(
    `INSERT INTO answers (id, user_id, question, answer, refused, citations, retrieved, support, latency_ms, provider, model, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    payload.id,
    userId,
    payload.question,
    payload.answer,
    payload.refused ? 1 : 0,
    JSON.stringify(payload.citations),
    JSON.stringify(retrieved.map((r) => ({ marker: r.marker, chunkId: r.chunkId, page: r.page }))),
    payload.grounding.ratio,
    payload.latencyMs,
    provider,
    model,
    nowIso(),
  );
}

/**
 * One question, end to end: retrieve, generate, then check the generation
 * against the passages before anyone sees it.
 *
 * The checks are the product. If nothing was retrieved, or the model declined,
 * or the answer carries no citation, or most of its sentences cannot be traced
 * back to a passage, the answer comes back as a refusal. The UI then shows the
 * closest passages instead of an answer, which is what "a wrong answer is worse
 * than no answer" has to mean in code.
 */
export async function* answerQuestion(
  database: DB,
  userId: string,
  question: string,
  options: AnswerOptions,
): AsyncGenerator<AnswerEvent, void, unknown> {
  const started = Date.now();
  const provider = getChatProvider();

  yield { type: 'status', stage: 'searching', detail: 'Searching your library' };

  const hits: Retrieved[] = await retrieve(database, userId, question, {
    topK: config.retrieval.topK,
    candidates: config.retrieval.candidates,
    documentIds: options.documentIds,
  }).catch((err: Error) => {
    log.error('retrieval failed', { message: err.message });
    throw err;
  });

  const sources = toPromptSources(hits);
  const sourcePassages = toSourcePassages(sources);

  const finish = (
    payload: Omit<AnswerPayload, 'id' | 'question' | 'latencyMs' | 'provider' | 'model'>,
  ): AnswerPayload => {
    const full: AnswerPayload = {
      id: newId('ans'),
      question,
      latencyMs: Date.now() - started,
      provider: provider.name,
      model: provider.model,
      ...payload,
    };
    persist(database, userId, full, sources, provider.name, provider.model);
    return full;
  };

  const refusal = (
    reason: RefusalReason,
    extra: Partial<Pick<AnswerPayload, 'citations' | 'grounding'>> = {},
  ): AnswerPayload =>
    finish({
      answer: REFUSAL_TEXT,
      refused: true,
      refusalReason: reason,
      citations: extra.citations ?? [],
      sources: sourcePassages,
      grounding: extra.grounding ?? {
        supportedSentences: 0,
        totalSentences: 0,
        ratio: 0,
        sentences: [],
        verdict: 'ok',
      },
    });

  if (!sources.length) {
    yield { type: 'done', payload: refusal('no-passages') };
    return;
  }

  const docCount = new Set(sources.map((s) => s.title)).size;
  yield {
    type: 'status',
    stage: 'reading',
    detail: `Reading ${sources.length} passage${sources.length === 1 ? '' : 's'} from ${docCount} document${docCount === 1 ? '' : 's'}`,
  };
  yield { type: 'status', stage: 'writing', detail: 'Writing the answer' };

  let text = '';
  const filter = refusalFilter();
  try {
    for await (const token of provider.stream({ question, sources, history: options.history }, options.signal)) {
      text += token;
      const released = filter(token);
      if (released) yield { type: 'token', text: released };
    }
  } catch (err) {
    if ((err as Error).name === 'AbortError') return;
    throw err;
  }

  if (isRefusal(text)) {
    yield { type: 'done', payload: refusal('model-declined') };
    return;
  }

  const citations = dedupeCitations(attributeCitations(text, sources));
  const grounding = groundingReport(text, sources);

  if (!citations.length) {
    yield { type: 'done', payload: refusal('no-citations', { grounding }) };
    return;
  }
  // No strong citation at all: the answer is about the documents rather than in
  // them. This is the shape of a guess, so it is withheld like one. It catches
  // the case a lexical grounding check cannot: a question whose words appear in
  // the document without the document answering it ("who is the chief
  // executive" against a page of job titles).
  if (!citations.some((citation) => citation.support === 'strong')) {
    yield {
      type: 'done',
      payload: finish({
        answer: text.trim(),
        refused: true,
        refusalReason: 'ungrounded',
        citations,
        sources: sourcePassages,
        grounding,
      }),
    };
    return;
  }
  if (grounding.totalSentences >= 2 && grounding.ratio < 0.35) {
    yield {
      type: 'done',
      payload: finish({
        answer: text.trim(),
        refused: true,
        refusalReason: 'ungrounded',
        citations,
        sources: sourcePassages,
        grounding,
      }),
    };
    return;
  }

  yield {
    type: 'done',
    payload: finish({
      answer: text.trim(),
      refused: false,
      refusalReason: null,
      citations,
      sources: sourcePassages,
      grounding,
    }),
  };
}

function dedupeCitations(citations: Citation[]): Citation[] {
  const best = new Map<string, Citation>();
  for (const citation of citations) {
    const existing = best.get(citation.chunkId);
    if (!existing || citation.supportScore > existing.supportScore) best.set(citation.chunkId, citation);
  }
  return [...best.values()].sort((a, b) => a.marker - b.marker);
}

export async function collectAnswer(
  database: DB,
  userId: string,
  question: string,
  options: AnswerOptions,
): Promise<AnswerPayload> {
  let payload: AnswerPayload | null = null;
  for await (const event of answerQuestion(database, userId, question, options)) {
    if (event.type === 'done') payload = event.payload;
  }
  if (!payload) throw new Error('Answer stream ended without a result.');
  return payload;
}
